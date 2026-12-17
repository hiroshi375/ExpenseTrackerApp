import { ScanCommand, type TransactWriteCommandInput } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";

export type ListCategoriesEvent = {
    fieldName: "listGroupCategories";
    identity: unknown;
    arguments: Schema["listGroupCategories"]["args"];
};

export function canManageGroupCategories(role: string) {
    return role === "OWNER" || role === "ADMIN";
}

export async function listGroupCategories(
    { identity, arguments: { groupId, nextId } }: ListCategoriesEvent,
    issuer: string,
    tables: { membership: string; group: string; category: string },
) {
    const reader = createAuthorizationReader(tables.membership, tables.group);
    await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
    // Use the existing primary key for pagination without altering the deployed table.
    const page = await dynamo.send(new ScanCommand({
        TableName: tables.category,
        ConsistentRead: true,
        FilterExpression: "groupId = :groupId AND #status IN (:active, :archived)",
        ProjectionExpression: "id, groupId, #name, #status, color",
        ExpressionAttributeNames: { "#status": "status", "#name": "name" },
        ExpressionAttributeValues: { ":groupId": groupId, ":active": "ACTIVE", ":archived": "ARCHIVED" },
        ExclusiveStartKey: nextId ? { id: nextId } : undefined,
        Limit: 100,
    }));
    const { role } = await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
    const items = (page.Items ?? []).filter((item) =>
        item.groupId === groupId && typeof item.id === "string" && typeof item.name === "string" &&
        (item.status === "ACTIVE" || item.status === "ARCHIVED"),
    ).map(({ id, name, status, color }) => ({
        id, name, archived: status === "ARCHIVED", color: typeof color === "string" ? color : null,
    }));
    return { items, nextId: page.LastEvaluatedKey?.id, canManage: canManageGroupCategories(role) };
}

export function normalizeCategoryId(id: string | null | undefined) {
    return id?.trim() || "default";
}

export function activeCategoryConditions(
    table: string,
    groupId: string,
    categoryIds: (string | undefined)[],
): NonNullable<TransactWriteCommandInput["TransactItems"]> {
    const selected = [...new Set(categoryIds)].filter((id): id is string => !!id && id !== "default");
    return selected.map((id) => ({
        ConditionCheck: {
            TableName: table,
            Key: { id },
            ConditionExpression: "groupId = :groupId AND #status = :active",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: { ":groupId": groupId, ":active": "ACTIVE" },
        },
    }));
}
