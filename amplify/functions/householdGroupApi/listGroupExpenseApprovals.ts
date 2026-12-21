import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { canReviewGroupExpenses } from "../../data/expenseReviewRoles";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { readExpenseApprovalStates } from "./expenseApprovalState";

export const APPROVAL_TRANSACTION_INDEX = "approvalRequestsByTransaction";

export async function listGroupExpenseApprovals(
    identity: unknown,
    { transactionId, beforeRequestedAt, beforeRequestId }: Schema["listGroupExpenseApprovals"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; request: string; history: string },
    approvalReadOnly: boolean,
) {
    const userId = requireCognitoUserId(identity, issuer);
    if (!transactionId.trim() || Boolean(beforeRequestedAt) !== Boolean(beforeRequestId)) {
        throw new Error("Invalid approval history request.");
    }

    const { Item: expense } = await dynamo.send(new GetCommand({
        TableName: tables.transaction,
        Key: { id: transactionId },
        ConsistentRead: true,
        ProjectionExpression: "#type, deletedAt, groupId, createdByUserId, title, amount, updatedAt, approvalStatus, activeApprovalRequestId, latestApprovalRequestId",
        ExpressionAttributeNames: { "#type": "type" },
    }));
    if (!expense || expense.deletedAt !== undefined || expense.type !== "expense") {
        throw new Error("Unauthorized.");
    }

    const reader = createAuthorizationReader(tables.membership, tables.group);
    const membership = await requireActiveHouseholdMembership(identity, expense.groupId, issuer, reader);
    const isCreator = expense.createdByUserId === userId;
    const canReview = canReviewGroupExpenses(membership.role);
    if (!isCreator && !canReview) {
        throw new Error("Unauthorized.");
    }

    const page = await dynamo.send(new QueryCommand({
        TableName: tables.request,
        IndexName: APPROVAL_TRANSACTION_INDEX,
        KeyConditionExpression: "transactionId = :transactionId",
        ExpressionAttributeValues: { ":transactionId": transactionId },
        ExclusiveStartKey: beforeRequestedAt && beforeRequestId
            ? { transactionId, requestedAt: beforeRequestedAt, requestId: beforeRequestId }
            : undefined,
        ScanIndexForward: false,
        Limit: 10,
    }));
    const { groupId } = membership;
    const { activeApprovalRequestId, updatedAt, approvalStatus } = expense;
    const requests = page.Items ?? [];
    // Transaction can reflect a submission or decision before the GSI catches up.
    const latestRequestId = expense.latestApprovalRequestId ?? activeApprovalRequestId;
    if (!beforeRequestId && latestRequestId && !requests.some((item) => item.requestId === latestRequestId)) {
        const { Item } = await dynamo.send(new GetCommand({
            TableName: tables.request,
            Key: { requestId: latestRequestId },
            ConsistentRead: true,
        }));
        if (Item) requests.unshift(Item);
    }
    const items = await Promise.all(requests
        .filter((request) => request.groupId === groupId && request.transactionId === transactionId)
        .map(async ({ requestId, requestedAt, requestedTitle, requestedAmount, status }) => {
            const { Items } = await dynamo.send(new QueryCommand({
                TableName: tables.history,
                KeyConditionExpression: "requestId = :requestId",
                ExpressionAttributeValues: { ":requestId": requestId },
                ConsistentRead: true,
                Limit: 2, // SUBMITTED and at most one terminal event under the current workflow.
            }));
            const events = (Items ?? [])
                .filter((item) => item.groupId === groupId && item.transactionId === transactionId)
                .map(({ eventKey, action, occurredAt, actorRole }) => ({ eventKey, action, occurredAt, actorRole }));
            const lastAction = events.at(-1)?.action;
            return {
                requestId, requestedAt, requestedTitle, requestedAmount,
                status: lastAction && lastAction !== "SUBMITTED" ? lastAction : status,
                events,
            };
        }));

    const [approvalState] = await readExpenseApprovalStates([{
        id: transactionId, groupId, approvalStatus, activeApprovalRequestId,
        latestApprovalRequestId: expense.latestApprovalRequestId,
    }], tables.request);
    const currentMembership = await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
    const mayReview = canReviewGroupExpenses(currentMembership.role);
    if (!isCreator && !mayReview) {
        throw new Error("Unauthorized.");
    }
    const canSubmit = isCreator && !activeApprovalRequestId &&
        typeof expense.title === "string" && typeof expense.amount === "number" && Number.isFinite(expense.amount) &&
        typeof updatedAt === "string" && Number.isFinite(Date.parse(updatedAt)) &&
        (approvalStatus == null || ["", "pending", "rejected"].includes(approvalStatus));
    return {
        items,
        nextRequestedAt: page.LastEvaluatedKey?.requestedAt,
        nextRequestId: page.LastEvaluatedKey?.requestId,
        submitVersion: !approvalReadOnly && canSubmit ? updatedAt : undefined,
        submitTitle: !approvalReadOnly && canSubmit ? expense.title : undefined,
        submitAmount: !approvalReadOnly && canSubmit ? expense.amount : undefined,
        reviewRequestId: !approvalReadOnly && mayReview ? activeApprovalRequestId : undefined,
        hasPendingRequest: Boolean(activeApprovalRequestId),
        approvalStatus,
        approvalState,
        approvalReadOnly,
    };
}
