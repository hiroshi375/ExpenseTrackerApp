import { activeCategoryConditions, normalizeCategoryId } from "./groupCategories";
import { randomUUID } from "node:crypto";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { saveExpenseRegistration } from "./receiptRegistration";
import { activeMembershipConditions, normalizeExpenseDetails } from "./expenseWrite";

type ExpenseInput = Schema["createGroupExpense"]["args"];

export async function createGroupExpense(
    identity: unknown,
    input: ExpenseInput,
    issuer: string,
    tables: { membership: string; group: string; transaction: string; category: string; registration: string },
) {
    const membership = await requireActiveHouseholdMembership(
        identity,
        input.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    const details = normalizeExpenseDetails(input);
    const categoryId = normalizeCategoryId(input.categoryId);
    const { groupId, userId } = membership;
    const id = randomUUID();
    const now = new Date().toISOString();
    const item = {
        id,
        __typename: "Transaction",
        ...details,
        type: "expense",
        categoryId,
        groupId,
        userId,
        createdByUserId: userId,
        createdAt: now,
        updatedAt: now,
    };
    const [savedId] = await saveExpenseRegistration({
        table: tables.registration,
        membership,
        requestId: input.requestId,
        payload: { mode: "single", details, categoryId },
        receiptKey: details.receiptImage,
        expenseIds: [id],
        writes: [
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
    });
    return savedId;
}
