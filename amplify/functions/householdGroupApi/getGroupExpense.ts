import { GetCommand } from "@aws-sdk/lib-dynamodb";

import { canReviewGroupExpenses } from "../../data/expenseReviewRoles";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { canDeleteExpense } from "./expenseWrite";
import { readExpenseApprovalStates } from "./expenseApprovalState";

export async function getGroupExpense(
    identity: unknown,
    { id }: Schema["getGroupExpense"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; request: string },
) {
    requireCognitoUserId(identity, issuer);
    if (!id.trim()) {
        throw new Error("Unauthorized.");
    }

    const { Item: expense } = await dynamo.send(new GetCommand({
        TableName: tables.transaction,
        Key: { id },
        ConsistentRead: true,
        ProjectionExpression: "id, groupId, #type, deletedAt, categoryId, createdByUserId, updatedAt, title, amount, paymentMethod, transactionDate, storeName, description, receiptImage, approvalStatus, activeApprovalRequestId, latestApprovalRequestId",
        ExpressionAttributeNames: { "#type": "type" },
    }));

    if (!expense || expense.deletedAt !== undefined || expense.type !== "expense") {
        throw new Error("Unauthorized.");
    }

    const reader = createAuthorizationReader(tables.membership, tables.group);
    const { groupId } = await requireActiveHouseholdMembership(identity, expense.groupId, issuer, reader);
    const [approvalState] = await readExpenseApprovalStates([{
        id, groupId,
        approvalStatus: expense.approvalStatus,
        activeApprovalRequestId: expense.activeApprovalRequestId,
        latestApprovalRequestId: expense.latestApprovalRequestId,
    }], tables.request);
    const { userId, role } = await requireActiveHouseholdMembership(identity, groupId, issuer, reader);

    const { title, amount, paymentMethod, transactionDate, storeName, description, receiptImage } = expense;
    const version = typeof expense.updatedAt === "string" && Number.isFinite(Date.parse(expense.updatedAt))
        ? expense.updatedAt
        : null;
    return {
        id, groupId, categoryId: expense.categoryId, title, amount, paymentMethod, transactionDate, storeName, description, receiptImage, approvalState,
        editVersion: expense.createdByUserId === userId ? version : null,
        deleteVersion: process.env.APPROVAL_READ_ONLY !== "1" && canDeleteExpense(expense, userId, role)
            ? version
            : null,
        canViewApprovalHistory: expense.createdByUserId === userId || canReviewGroupExpenses(role),
    };
}
