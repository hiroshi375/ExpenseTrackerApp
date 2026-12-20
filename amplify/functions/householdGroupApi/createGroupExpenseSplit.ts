import { activeCategoryConditions, normalizeCategoryId } from "./groupCategories";
import { randomUUID } from "node:crypto";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { saveExpenseRegistration } from "./receiptRegistration";
import { activeMembershipConditions, normalizeExpenseDetails } from "./expenseWrite";

// DynamoDB の最大100操作のうち2操作は所属とグループの条件チェックに使う。
const MAX_SPLIT_ITEMS = 98;

export async function createGroupExpenseSplit(
    identity: unknown,
    input: Schema["createGroupExpenseSplit"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; category: string; registration: string },
) {
    const membership = await requireActiveHouseholdMembership(
        identity,
        input.groupId,
        issuer,
        createAuthorizationReader(tables.membership, tables.group),
    );
    if (!Array.isArray(input.items) || !input.items.length || input.items.length > MAX_SPLIT_ITEMS) {
        throw new Error("明細は1件以上98件以下で指定してください。");
    }

    const { groupId, userId } = membership;
    const now = new Date().toISOString();
    const details = input.items.map((line) => {
        if (!line || line.amount === 0) {
            throw new Error("各明細に件名と0以外の金額を入力してください。");
        }
        const expense = normalizeExpenseDetails({
            title: line.title,
            amount: line.amount,
            description: line.description,
            paymentMethod: input.paymentMethod,
            transactionDate: input.transactionDate,
            storeName: input.storeName ?? "",
            receiptImage: input.receiptImage,
        }, true);
        // Only the dedicated selection field is a managed category reference.
        return { ...expense, categoryId: normalizeCategoryId(line.selectedCategoryId) };
    });
    const records = details.map((expense) => ({
        ...expense,
        id: randomUUID(),
        __typename: "Transaction",
        type: "expense",
        groupId,
        userId,
        createdByUserId: userId,
        createdAt: now,
        updatedAt: now,
    }));

    const categories = activeCategoryConditions(tables.category, groupId, records.map((item) => item.categoryId));
    if (records.length + categories.length > MAX_SPLIT_ITEMS) {
        throw new Error("明細数と使用するカテゴリの種類数の合計を98以下にしてください。");
    }

    return saveExpenseRegistration({
        table: tables.registration,
        membership,
        requestId: input.requestId,
        payload: { mode: "split", details },
        receiptKey: details[0].receiptImage,
        expenseIds: records.map((item) => item.id),
        writes: [
            ...activeMembershipConditions(tables, membership),
            ...categories,
            ...records.map((item) => ({
                Put: {
                    TableName: tables.transaction,
                    Item: item,
                    ConditionExpression: "attribute_not_exists(id)",
                },
            })),
        ],
    });
}
