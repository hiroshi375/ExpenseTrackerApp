import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions } from "./expenseWrite";

export async function renameHouseholdGroup(
    identity: unknown,
    input: Schema["renameHouseholdGroup"]["args"],
    issuer: string,
    tables: { membership: string; group: string },
) {
    const membership = await requireActiveHouseholdMembership(
        identity,
        input.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    if (membership.role !== "OWNER") {
        throw new Error("Unauthorized.");
    }

    const name = input.name.trim();
    if (!name) {
        throw new Error("グループ名を入力してください。");
    }

    // DynamoDB では同一アイテムに ConditionCheck と Update を指定できない。
    const [membershipCheck] = activeMembershipConditions(tables, membership);
    await dynamo.send(new TransactWriteCommand({
        TransactItems: [
            membershipCheck,
            {
                Update: {
                    TableName: tables.group,
                    Key: { groupId: membership.groupId },
                    UpdateExpression: "SET #name = :name, updatedAt = :updatedAt",
                    ConditionExpression: "#status = :active",
                    ExpressionAttributeNames: { "#name": "name", "#status": "status" },
                    ExpressionAttributeValues: {
                        ":name": name,
                        ":updatedAt": new Date().toISOString(),
                        ":active": "ACTIVE",
                    },
                },
            },
        ],
    }));
    return membership.groupId;
}
