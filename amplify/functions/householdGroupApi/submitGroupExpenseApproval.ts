import { randomUUID } from "node:crypto";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions } from "./expenseWrite";

export async function submitGroupExpenseApproval(
    identity: unknown,
    { transactionId, expectedUpdatedAt }: Schema["submitGroupExpenseApproval"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; request: string; history: string },
) {
    const userId = requireCognitoUserId(identity, issuer);
    if (!transactionId.trim() || !Number.isFinite(Date.parse(expectedUpdatedAt))) {
        throw new Error("Invalid approval submission.");
    }

    const { Item: expense } = await dynamo.send(new GetCommand({
        TableName: tables.transaction,
        Key: { id: transactionId },
        ConsistentRead: true,
        ProjectionExpression: "#type, deletedAt, groupId, createdByUserId, updatedAt, title, amount",
        ExpressionAttributeNames: { "#type": "type" },
    }));
    if (!expense || expense.deletedAt !== undefined || expense.type !== "expense" || expense.createdByUserId !== userId ||
        typeof expense.groupId !== "string" || !expense.groupId) {
        throw new Error("Unauthorized.");
    }

    const membership = await requireActiveHouseholdMembership(
        identity,
        expense.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    if (expense.updatedAt !== expectedUpdatedAt ||
        typeof expense.title !== "string" || !Number.isFinite(expense.amount)) {
        throw new Error("Expense has changed or cannot be submitted.");
    }

    const requestId = randomUUID();
    const requestedAt = new Date().toISOString();
    const { groupId } = membership;
    const common = { requestId, transactionId, groupId, createdAt: requestedAt, updatedAt: requestedAt };

    // The conditional write on Transaction serializes concurrent submissions.
    // The decision API will clear this pointer in the same write as the final status.
    await dynamo.send(new TransactWriteCommand({
        ClientRequestToken: requestId,
        TransactItems: [
            ...activeMembershipConditions(tables, membership),
            {
                Update: {
                    TableName: tables.transaction,
                    Key: { id: transactionId },
                    UpdateExpression: "SET activeApprovalRequestId = :requestId, latestApprovalRequestId = :requestId",
                    ConditionExpression: "attribute_not_exists(deletedAt) AND attribute_not_exists(activeApprovalRequestId) AND " +
                        "#type = :expense AND groupId = :groupId AND createdByUserId = :userId AND " +
                        "updatedAt = :version AND (attribute_not_exists(approvalStatus) OR " +
                        "approvalStatus IN (:pending, :rejected, :empty, :null))",
                    ExpressionAttributeNames: { "#type": "type" },
                    ExpressionAttributeValues: {
                        ":requestId": requestId,
                        ":expense": "expense",
                        ":groupId": groupId,
                        ":userId": userId,
                        ":version": expectedUpdatedAt,
                        ":pending": "pending",
                        ":rejected": "rejected",
                        ":empty": "",
                        ":null": null,
                    },
                },
            },
            {
                Put: {
                    TableName: tables.request,
                    Item: {
                        ...common,
                        requestedByUserId: userId,
                        requestedAt,
                        transactionUpdatedAt: expectedUpdatedAt,
                        requestedTitle: expense.title,
                        requestedAmount: expense.amount,
                        status: "PENDING",
                        "status#requestedAt": `PENDING#${requestedAt}`,
                    },
                    ConditionExpression: "attribute_not_exists(requestId)",
                },
            },
            {
                Put: {
                    TableName: tables.history,
                    Item: {
                        ...common,
                        eventKey: "000001",
                        action: "SUBMITTED",
                        nextStatus: "PENDING",
                        actorUserId: userId,
                        actorRole: membership.role,
                        occurredAt: requestedAt,
                    },
                    ConditionExpression: "attribute_not_exists(requestId)",
                },
            },
        ],
    }));
    return requestId;
}
