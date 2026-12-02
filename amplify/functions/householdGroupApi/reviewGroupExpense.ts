import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";

import { canReviewGroupExpenses } from "../../data/expenseReviewRoles";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions } from "./expenseWrite";

export async function reviewGroupExpense(
    identity: unknown,
    { id, decision }: Schema["reviewGroupExpense"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string },
) {
    requireCognitoUserId(identity, issuer);
    if (!id.trim() || (decision !== "approved" && decision !== "rejected")) {
        throw new Error("Unauthorized.");
    }

    const { Item: expense } = await dynamo.send(new GetCommand({
        TableName: tables.transaction,
        Key: { id },
        ConsistentRead: true,
        ProjectionExpression: "groupId, #type, updatedAt",
        ExpressionAttributeNames: { "#type": "type" },
    }));

    if (!expense || expense.type !== "expense") {
        throw new Error("Unauthorized.");
    }

    const membership = await requireActiveHouseholdMembership(
        identity,
        expense.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    if (!canReviewGroupExpenses(membership.role)) {
        throw new Error("Unauthorized.");
    }

    const previousTime = Date.parse(expense.updatedAt);
    const updatedAt = new Date(
        Number.isFinite(previousTime) ? Math.max(Date.now(), previousTime + 1) : Date.now(),
    ).toISOString();

    await dynamo.send(new TransactWriteCommand({
        TransactItems: [
            ...activeMembershipConditions(tables, membership),
            {
                Update: {
                    TableName: tables.transaction,
                    Key: { id },
                    UpdateExpression: "SET approvalStatus = :decision, updatedAt = :updatedAt",
                    ConditionExpression: "attribute_not_exists(activeApprovalRequestId) AND attribute_not_exists(latestApprovalRequestId) AND groupId = :groupId AND #type = :expense AND (attribute_not_exists(approvalStatus) OR approvalStatus IN (:pending, :empty, :null)) AND " +
                        (expense.updatedAt === undefined ? "attribute_not_exists(updatedAt)" : "updatedAt = :previous"),
                    ExpressionAttributeNames: { "#type": "type" },
                    ExpressionAttributeValues: {
                        ":groupId": membership.groupId,
                        ":expense": "expense",
                        ":decision": decision,
                        ":updatedAt": updatedAt,
                        ":pending": "pending",
                        ":empty": "",
                        ":null": null,
                        ...(expense.updatedAt === undefined ? {} : { ":previous": expense.updatedAt }),
                    },
                },
            },
        ],
    }));
    return id;
}
