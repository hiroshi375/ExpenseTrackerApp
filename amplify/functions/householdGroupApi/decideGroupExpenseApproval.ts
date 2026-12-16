import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { canReviewGroupExpenses } from "../../data/expenseReviewRoles";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions } from "./expenseWrite";

export async function decideGroupExpenseApproval(
    identity: unknown,
    { requestId, decision }: Schema["decideGroupExpenseApproval"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; request: string; history: string },
) {
    const actorUserId = requireCognitoUserId(identity, issuer);
    if (!requestId.trim() || (decision !== "approved" && decision !== "rejected")) {
        throw new Error("Invalid approval decision.");
    }

    const { Item: request } = await dynamo.send(new GetCommand({
        TableName: tables.request,
        Key: { requestId },
        ConsistentRead: true,
    }));
    if (!request) {
        throw new Error("Unauthorized.");
    }

    const membership = await requireActiveHouseholdMembership(
        identity,
        request.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    if (!canReviewGroupExpenses(membership.role)) {
        throw new Error("Unauthorized.");
    }
    if (request.status !== "PENDING") {
        throw new Error("Approval request is no longer pending.");
    }

    const { transactionId, requestedAt, transactionUpdatedAt } = request;
    const { groupId } = membership;
    const { Item: expense } = await dynamo.send(new GetCommand({
        TableName: tables.transaction,
        Key: { id: transactionId },
        ConsistentRead: true,
        ProjectionExpression: "#type, deletedAt, groupId, updatedAt, activeApprovalRequestId",
        ExpressionAttributeNames: { "#type": "type" },
    }));
    if (!expense || expense.deletedAt !== undefined || expense.type !== "expense" ||
        expense.groupId !== groupId || expense.activeApprovalRequestId !== requestId) {
        throw new Error("Approval request no longer matches this expense.");
    }

    const expenseTime = Date.parse(expense.updatedAt);
    if (!Number.isFinite(expenseTime)) {
        throw new Error("Invalid expense version.");
    }

    // An edited expense must be submitted again before its new contents can be approved.
    const superseded = expense.updatedAt !== transactionUpdatedAt;
    const status = superseded ? "SUPERSEDED" : decision === "approved" ? "APPROVED" : "REJECTED";
    const now = Date.now();
    const occurredAt = new Date(now).toISOString();
    const updatedAt = new Date(Math.max(now, expenseTime + 1)).toISOString();

    await dynamo.send(new TransactWriteCommand({
        TransactItems: [
            ...activeMembershipConditions(tables, membership),
            {
                Update: {
                    TableName: tables.transaction,
                    Key: { id: transactionId },
                    UpdateExpression: superseded
                        ? "REMOVE activeApprovalRequestId"
                        : "SET approvalStatus = :decision, updatedAt = :updatedAt REMOVE activeApprovalRequestId",
                    ConditionExpression: "attribute_not_exists(deletedAt) AND #type = :expense AND groupId = :groupId AND " +
                        "activeApprovalRequestId = :requestId AND updatedAt = :version",
                    ExpressionAttributeNames: { "#type": "type" },
                    ExpressionAttributeValues: {
                        ":expense": "expense",
                        ":groupId": groupId,
                        ":requestId": requestId,
                        ":version": expense.updatedAt,
                        ...(!superseded && { ":decision": decision, ":updatedAt": updatedAt }),
                    },
                },
            },
            {
                Update: {
                    TableName: tables.request,
                    Key: { requestId },
                    UpdateExpression: "SET #status = :status, #groupStatusKey = :groupStatusKey, " +
                        "decidedByUserId = :actorUserId, decidedAt = :occurredAt, updatedAt = :occurredAt",
                    ConditionExpression: "#status = :pending AND transactionId = :transactionId AND " +
                        "groupId = :groupId AND requestedAt = :requestedAt AND transactionUpdatedAt = :submittedVersion",
                    ExpressionAttributeNames: {
                        "#status": "status",
                        "#groupStatusKey": "status#requestedAt",
                    },
                    ExpressionAttributeValues: {
                        ":status": status,
                        ":groupStatusKey": `${status}#${requestedAt}`,
                        ":actorUserId": actorUserId,
                        ":occurredAt": occurredAt,
                        ":pending": "PENDING",
                        ":transactionId": transactionId,
                        ":groupId": groupId,
                        ":requestedAt": requestedAt,
                        ":submittedVersion": transactionUpdatedAt,
                    },
                },
            },
            {
                Put: {
                    TableName: tables.history,
                    Item: {
                        requestId,
                        eventKey: "000002",
                        transactionId,
                        groupId,
                        action: status,
                        previousStatus: "PENDING",
                        nextStatus: status,
                        actorUserId,
                        actorRole: membership.role,
                        occurredAt,
                        createdAt: occurredAt,
                        updatedAt: occurredAt,
                    },
                    ConditionExpression: "attribute_not_exists(requestId)",
                },
            },
        ],
    }));
    return status;
}
