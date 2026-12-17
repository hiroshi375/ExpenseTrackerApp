import { activeCategoryConditions, normalizeCategoryId } from "./groupCategories";
import { randomUUID } from "node:crypto";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { validateReceiptAttachment } from "./receiptAccess";
import { dynamo } from "./dynamo";
import { activeMembershipConditions, normalizeExpenseDetails } from "./expenseWrite";

type ExpenseInput = Schema["createGroupExpense"]["args"];

export async function createGroupExpense(
    identity: unknown,
    input: ExpenseInput,
    issuer: string,
    tables: { membership: string; group: string; transaction: string; category: string },
) {
    const membership = await requireActiveHouseholdMembership(
        identity,
        input.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    await validateReceiptAttachment(input.receiptImage, membership);
    const { groupId, userId } = membership;
    const id = randomUUID();
    const now = new Date().toISOString();
    const item = {
        id,
        __typename: "Transaction",
        ...normalizeExpenseDetails(input),
        type: "expense",
        categoryId: normalizeCategoryId(input.categoryId),
        groupId,
        userId,
        createdByUserId: userId,
        createdAt: now,
        updatedAt: now,
    };
    await dynamo.send(new TransactWriteCommand({
        ClientRequestToken: id,
        TransactItems: [
            ...activeMembershipConditions(tables, membership),
            ...activeCategoryConditions(tables.category, groupId, [item.categoryId]),
            {
                Put: {
                    TableName: tables.transaction,
                    Item: item,
                    ConditionExpression: "attribute_not_exists(id)",
                },
            },
        ],
    }));
    return id;
}
