import { activeCategoryConditions, normalizeCategoryId } from "./groupCategories";
import { randomUUID } from "node:crypto";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { validateReceiptAttachment } from "./receiptAccess";
import { dynamo } from "./dynamo";
import { activeMembershipConditions, normalizeExpenseDetails } from "./expenseWrite";

// DynamoDB の最大100操作のうち2操作は所属とグループの条件チェックに使う。
const MAX_SPLIT_ITEMS = 98;

export async function createGroupExpenseSplit(
    identity: unknown,
    input: Schema["createGroupExpenseSplit"]["args"],
    issuer: string,
    tables: { membership: string; group: string; transaction: string; category: string },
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

    await validateReceiptAttachment(input.receiptImage, membership);
    const { groupId, userId } = membership;
    const now = new Date().toISOString();
    const records = input.items.map((line) => {
        if (!line || line.amount === 0) {
            throw new Error("各明細に件名と0以外の金額を入力してください。");
        }
        const details = normalizeExpenseDetails({
            title: line.title,
            amount: line.amount,
            description: line.description,
            paymentMethod: input.paymentMethod,
            transactionDate: input.transactionDate,
            storeName: input.storeName ?? "",
            receiptImage: input.receiptImage,
        }, true);
        return {
            ...details,
            id: randomUUID(),
            __typename: "Transaction",
            type: "expense",
            // Older clients send free-form OCR text in categoryId. Only the dedicated
            // selection field may be used as a reference to a managed category.
            categoryId: normalizeCategoryId(line.selectedCategoryId),
            groupId,
            userId,
            createdByUserId: userId,
            createdAt: now,
            updatedAt: now,
        };
    });

    const categories = activeCategoryConditions(tables.category, groupId, records.map((item) => item.categoryId));
    if (records.length + categories.length > MAX_SPLIT_ITEMS) {
        throw new Error("明細数と使用するカテゴリの種類数の合計を98以下にしてください。");
    }

    await dynamo.send(new TransactWriteCommand({
        ClientRequestToken: randomUUID(),
        TransactItems: [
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
    }));
    return records.map((item) => item.id);
}
