import { GetCommand } from "@aws-sdk/lib-dynamodb";

import { canReviewGroupExpenses } from "../../data/expenseReviewRoles";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";

export async function getGroupExpense(
    identity: unknown,
    { id }: Schema["getGroupExpense"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string },
) {
    requireCognitoUserId(identity, issuer);
    if (!id.trim()) {
        throw new Error("Unauthorized.");
    }

    const { Item: expense } = await dynamo.send(new GetCommand({
        TableName: tables.transaction,
        Key: { id },
        ConsistentRead: true,
        ProjectionExpression: "id, groupId, #type, createdByUserId, updatedAt, title, amount, paymentMethod, transactionDate, storeName, description, receiptImage",
        ExpressionAttributeNames: { "#type": "type" },
    }));

    if (!expense || expense.type !== "expense") {
        throw new Error("Unauthorized.");
    }

    const { userId, role } = await requireActiveHouseholdMembership(
        identity,
        expense.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );

    const { title, amount, paymentMethod, transactionDate, storeName, description, receiptImage } = expense;
    const editVersion = expense.createdByUserId === userId &&
        typeof expense.updatedAt === "string" && Number.isFinite(Date.parse(expense.updatedAt))
        ? expense.updatedAt
        : null;
    return { id, title, amount, paymentMethod, transactionDate, storeName, description, receiptImage, editVersion,
        canViewApprovalHistory: expense.createdByUserId === userId || canReviewGroupExpenses(role),
    };
}
