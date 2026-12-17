import { activeCategoryConditions, normalizeCategoryId } from "./groupCategories";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { validateReceiptAttachment } from "./receiptAccess";
import { dynamo } from "./dynamo";
import { activeMembershipConditions, normalizeExpenseDetails } from "./expenseWrite";

export async function updateGroupExpense(
    identity: unknown,
    input: Schema["updateGroupExpense"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; category: string },
) {
    const userId = requireCognitoUserId(identity, issuer);
    const details = normalizeExpenseDetails(input);
    const key = { id: input.id };
    const { Item: expense } = await dynamo.send(new GetCommand({
        TableName: tables.transaction,
        Key: key,
        ConsistentRead: true,
        ProjectionExpression: "groupId, createdByUserId, #type, deletedAt, updatedAt, categoryId",
        ExpressionAttributeNames: { "#type": "type" },
    }));

    if (!expense || expense.deletedAt !== undefined || expense.type !== "expense" || expense.createdByUserId !== userId) {
        throw new Error("Unauthorized.");
    }

    const membership = await requireActiveHouseholdMembership(
        identity,
        expense.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    await validateReceiptAttachment(input.receiptImage, membership);
    const previousTime = Date.parse(input.expectedUpdatedAt);
    if (expense.updatedAt !== input.expectedUpdatedAt || !Number.isFinite(previousTime)) {
        throw new Error("Expense has changed. Reload it before editing.");
    }

    const updatedAt = new Date(Math.max(Date.now(), previousTime + 1)).toISOString();
    const newCategoryId = input.categoryId == null ? undefined : normalizeCategoryId(input.categoryId);
    const categoryId = newCategoryId !== expense.categoryId ? newCategoryId : undefined;
    const entries = Object.entries({ ...details, updatedAt, ...(categoryId && { categoryId }) });
    const names = Object.fromEntries(entries.map(([field]) => [`#${field}`, field]));
    const values = Object.fromEntries(entries.map(([field, value]) => [`:${field}`, value]));
    const updates = entries.map(([field]) => `#${field} = :${field}`).join(", ");
    await dynamo.send(new TransactWriteCommand({
        TransactItems: [
            ...activeMembershipConditions(tables, membership),
            ...activeCategoryConditions(tables.category, membership.groupId, [categoryId]),
            {
                Update: {
                    TableName: tables.transaction,
                    Key: key,
                    UpdateExpression: `SET ${updates}`,
                    ConditionExpression: "attribute_not_exists(deletedAt) AND groupId = :groupId AND createdByUserId = :userId AND #type = :expense AND #updatedAt = :expectedUpdatedAt",
                    ExpressionAttributeNames: { ...names, "#type": "type" },
                    ExpressionAttributeValues: {
                        ...values,
                        ":groupId": membership.groupId,
                        ":userId": userId,
                        ":expense": "expense",
                        ":expectedUpdatedAt": input.expectedUpdatedAt,
                    },
                },
            },
        ],
    }));
    return input.id;
}
