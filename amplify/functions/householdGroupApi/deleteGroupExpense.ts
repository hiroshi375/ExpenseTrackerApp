import { GetCommand, TransactWriteCommand, type TransactWriteCommandInput } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions, canDeleteExpense } from "./expenseWrite";

export async function deleteGroupExpense(
    identity: unknown,
    { id, expectedUpdatedAt }: Schema["deleteGroupExpense"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; request: string; history: string },
) {
    const userId = requireCognitoUserId(identity, issuer);
    const version = Date.parse(expectedUpdatedAt);
    if (!id.trim() || !Number.isFinite(version)) throw new Error("Invalid expense deletion.");

    const { Item: expense } = await dynamo.send(new GetCommand({
        TableName: tables.transaction, Key: { id }, ConsistentRead: true,
    }));
    if (!expense || expense.type !== "expense" || expense.deletedAt !== undefined) {
        throw new Error("Unauthorized.");
    }
    const membership = await requireActiveHouseholdMembership(
        identity, expense.groupId, issuer, createAuthorizationReader(tables.membership, tables.group),
    );
    const { groupId, role } = membership;
    const owner = role === "OWNER";
    if (!canDeleteExpense(expense, userId, role)) {
        throw new Error("Unauthorized.");
    }
    if (expense.updatedAt !== expectedUpdatedAt) throw new Error("Expense has changed. Reload before deleting.");

    const requestId = expense.activeApprovalRequestId;
    const deletedAt = new Date(Math.max(Date.now(), version + 1)).toISOString();
    const writes: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
        ...activeMembershipConditions(tables, membership),
        {
            Update: {
                TableName: tables.transaction,
                Key: { id },
                UpdateExpression: "SET deletedAt = :at, deletedByUserId = :userId, updatedAt = :at REMOVE activeApprovalRequestId",
                ConditionExpression: "attribute_not_exists(deletedAt) AND #type = :expense AND groupId = :groupId AND updatedAt = :version AND " +
                    (requestId ? "activeApprovalRequestId = :requestId" : "attribute_not_exists(activeApprovalRequestId)") +
                    (owner ? "" : " AND createdByUserId = :userId AND (attribute_not_exists(approvalStatus) OR approvalStatus IN (:empty, :nil, :pending, :rejected))"),
                ExpressionAttributeNames: { "#type": "type" },
                ExpressionAttributeValues: {
                    ":expense": "expense", ":groupId": groupId, ":version": expectedUpdatedAt,
                    ":at": deletedAt, ":userId": userId,
                    ...(requestId && { ":requestId": requestId }),
                    ...(!owner && { ":empty": "", ":nil": null, ":pending": "pending", ":rejected": "rejected" }),
                },
            },
        },
    ];

    if (requestId) {
        const { Item: request } = await dynamo.send(new GetCommand({
            TableName: tables.request, Key: { requestId }, ConsistentRead: true,
        }));
        if (!request || request.transactionId !== id || request.groupId !== groupId ||
            request.status !== "PENDING" || typeof request.requestedAt !== "string") {
            throw new Error("Approval request no longer matches this expense.");
        }
        writes.push({
            Update: {
                TableName: tables.request,
                Key: { requestId },
                UpdateExpression: "SET #status = :cancelled, #statusKey = :statusKey, decidedByUserId = :userId, decidedAt = :at, updatedAt = :at",
                ConditionExpression: "#status = :pending AND transactionId = :id AND groupId = :groupId AND requestedAt = :requestedAt",
                ExpressionAttributeNames: { "#status": "status", "#statusKey": "status#requestedAt" },
                ExpressionAttributeValues: {
                    ":cancelled": "CANCELLED", ":statusKey": `CANCELLED#${request.requestedAt}`,
                    ":userId": userId, ":at": deletedAt, ":pending": "PENDING",
                    ":id": id, ":groupId": groupId, ":requestedAt": request.requestedAt,
                },
            },
        }, {
            Put: {
                TableName: tables.history,
                Item: {
                    requestId, eventKey: "000002", groupId, transactionId: id,
                    action: "CANCELLED", previousStatus: "PENDING", nextStatus: "CANCELLED",
                    actorUserId: userId, actorRole: role, occurredAt: deletedAt,
                    createdAt: deletedAt, updatedAt: deletedAt,
                },
                ConditionExpression: "attribute_not_exists(requestId)",
            },
        });
    }

    await dynamo.send(new TransactWriteCommand({ TransactItems: writes }));
    return id;
}
