import { randomUUID } from "node:crypto";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { canManageGroupCategories } from "./groupCategories";
import { dynamo } from "./dynamo";
import { activeMembershipConditions } from "./expenseWrite";

type CategoryOperation =
    | "createGroupCategory"
    | "updateGroupCategory"
    | "archiveGroupCategory"
    | "restoreGroupCategory";

export type CategoryEvent = {
    [Operation in CategoryOperation]: {
        fieldName: Operation;
        identity: unknown;
        arguments: Schema[Operation]["args"];
    };
}[CategoryOperation];

function categoryName(name: string) {
    const trimmed = name.trim();
    if (!trimmed) {
        throw new Error("カテゴリ名を入力してください。");
    }
    return trimmed;
}

export async function manageGroupCategory(
    event: CategoryEvent,
    issuer: string,
    tables: { membership: string; group: string; category: string },
) {
    const membership = await requireActiveHouseholdMembership(
        event.identity,
        event.arguments.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    if (!canManageGroupCategories(membership.role)) {
        throw new Error("Unauthorized.");
    }

    const conditions = activeMembershipConditions(tables, membership);
    const updatedAt = new Date().toISOString();
    if (event.fieldName === "createGroupCategory") {
        const { name, color, iconImage } = event.arguments;
        const id = randomUUID();
        await dynamo.send(new TransactWriteCommand({
            TransactItems: [...conditions, {
                Put: {
                    TableName: tables.category,
                    Item: {
                        id,
                        __typename: "Category",
                        groupId: membership.groupId,
                        createdByUserId: membership.userId,
                        name: categoryName(name),
                        ...(color != null && { color }),
                        ...(iconImage != null && { iconImage }),
                        status: "ACTIVE",
                        createdAt: updatedAt,
                        updatedAt,
                    },
                    ConditionExpression: "attribute_not_exists(id)",
                },
            }],
        }));
        return id;
    }

    const { categoryId } = event.arguments;
    const editing = event.fieldName === "updateGroupCategory";
    const restoring = event.fieldName === "restoreGroupCategory";
    const names: Record<string, string> = { "#status": "status" };
    const values: Record<string, string | null> = {
        ":groupId": membership.groupId,
        ":previousStatus": restoring ? "ARCHIVED" : "ACTIVE",
        ":updatedAt": updatedAt,
    };
    const updates = ["updatedAt = :updatedAt"];
    if (editing) {
        const { name, color, iconImage } = event.arguments;
        names["#name"] = "name";
        values[":name"] = categoryName(name);
        updates.push("#name = :name");
        if (color !== undefined) {
            values[":color"] = color;
            updates.push("color = :color");
        }
        if (iconImage !== undefined) {
            values[":iconImage"] = iconImage;
            updates.push("iconImage = :iconImage");
        }
    } else {
        values[":nextStatus"] = restoring ? "ACTIVE" : "ARCHIVED";
        updates.push("#status = :nextStatus");
    }
    await dynamo.send(new TransactWriteCommand({
        TransactItems: [...conditions, {
            Update: {
                TableName: tables.category,
                Key: { id: categoryId },
                ConditionExpression: "groupId = :groupId AND #status = :previousStatus",
                UpdateExpression: "SET " + updates.join(", "),
                ExpressionAttributeNames: names,
                ExpressionAttributeValues: values,
            },
        }],
    }));
    return categoryId;
}
