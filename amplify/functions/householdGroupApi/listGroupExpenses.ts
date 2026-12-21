import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { canReviewGroupExpenses } from "../../data/expenseReviewRoles";
import { TRANSACTION_GROUP_INDEX } from "../../data/transactionIndexes";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { readExpenseApprovalStates } from "./expenseApprovalState";

export async function listGroupExpenses(
    identity: unknown,
    { groupId, nextId }: Schema["listGroupExpenses"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; request: string },
    pendingOnly = false,
) {
    const reader = createAuthorizationReader(tables.membership, tables.group);
    const authorize = async () => {
        const { role } = await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
        if (pendingOnly && !canReviewGroupExpenses(role)) throw new Error("Unauthorized.");
    };
    await authorize();

    const page = await dynamo.send(new QueryCommand({
        TableName: tables.transaction,
        IndexName: TRANSACTION_GROUP_INDEX,
        KeyConditionExpression: "groupId = :groupId",
        ExpressionAttributeValues: { ":groupId": groupId },
        ProjectionExpression: "id",
        ExclusiveStartKey: nextId ? { groupId, id: nextId } : undefined,
        Limit: 50,
    }));

    const keys = (page.Items ?? []).map(({ id }) => ({ id }));
    if (!keys.length) {
        await authorize();
        return { items: [], nextId: page.LastEvaluatedKey?.id as string | undefined };
    }

    // GSI の反映が遅れていても、現在の所属グループで照合してから返す。
    const result = await dynamo.send(new BatchGetCommand({
        RequestItems: {
            [tables.transaction]: {
                Keys: keys,
                ConsistentRead: true,
                ProjectionExpression: "id, groupId, #type, deletedAt, userId, categoryId, title, amount, paymentMethod, transactionDate, storeName, receiptImage, approvalStatus, description, activeApprovalRequestId, latestApprovalRequestId",
                ExpressionAttributeNames: { "#type": "type" },
            },
        },
    }));
    if (result.UnprocessedKeys?.[tables.transaction]?.Keys?.length) {
        throw new Error("Expense list is temporarily unavailable. Retry the page.");
    }

    const expenses = (result.Responses?.[tables.transaction] ?? [])
        .filter((item) => item.groupId === groupId && item.type === "expense" && item.deletedAt === undefined)
        .filter((item) => !pendingOnly || item.activeApprovalRequestId ||
            (!item.latestApprovalRequestId && item.approvalStatus === "pending"));
    const approvalStates = await readExpenseApprovalStates(expenses.map((item) => ({
        id: item.id,
        groupId,
        approvalStatus: item.approvalStatus,
        activeApprovalRequestId: item.activeApprovalRequestId,
        latestApprovalRequestId: item.latestApprovalRequestId,
    })), tables.request);
    await authorize();
    const items = expenses.map(({
        id, userId, categoryId, title, amount, paymentMethod, transactionDate, storeName, receiptImage,
        approvalStatus, description, activeApprovalRequestId, latestApprovalRequestId,
    }, index) => ({
        id, userId, categoryId, title, amount, paymentMethod, transactionDate, storeName, receiptImage,
        approvalStatus, description, approvalState: approvalStates[index],
        hasPendingApprovalRequest: Boolean(activeApprovalRequestId),
        hasApprovalRequestHistory: Boolean(latestApprovalRequestId || activeApprovalRequestId),
    }));
    return { items, nextId: page.LastEvaluatedKey?.id as string | undefined };
}
