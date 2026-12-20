import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions } from "./expenseWrite";
import { activeCategoryConditions, canManageGroupCategories } from "./groupCategories";

type BudgetOperation = "getGroupMonthlyBudget" | "saveGroupMonthlyBudget";
export type BudgetEvent = {
    [Operation in BudgetOperation]: {
        fieldName: Operation;
        identity: unknown;
        arguments: Schema[Operation]["args"];
    };
}[BudgetOperation];

type Budget = Schema["GroupMonthlyBudget"]["type"];
type Tables = { membership: string; group: string; category: string; budget: string };

const MAX_YEN = 2_147_483_647; // GraphQL Int
const MAX_CATEGORIES = 97; // 100 operations minus 2 membership checks and the budget write.

function isYen(amount: number) {
    return Number.isInteger(amount) && amount >= 0 && amount <= MAX_YEN;
}

export async function handleMonthlyBudget(event: BudgetEvent, issuer: string, tables: Tables): Promise<Budget> {
    const { groupId, month } = event.arguments;
    const reader = createAuthorizationReader(tables.membership, tables.group);
    const membership = await requireActiveHouseholdMembership(event.identity, groupId, issuer, reader);
    const canManage = canManageGroupCategories(membership.role);
    if (event.fieldName === "saveGroupMonthlyBudget" && !canManage) throw new Error("Unauthorized.");
    if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("月はYYYY-MMで指定してください。");

    const key = { groupId: membership.groupId, month };
    const { Item } = await dynamo.send(new GetCommand({
        TableName: tables.budget,
        Key: key,
        ConsistentRead: true,
    }));
    const previous = (Item ?? { monthlyAmount: null, categories: [], version: 0 }) as
        Pick<Budget, "monthlyAmount" | "categories" | "version" | "updatedAt">;

    if (event.fieldName === "getGroupMonthlyBudget") {
        const current = await requireActiveHouseholdMembership(event.identity, groupId, issuer, reader);
        return { ...key, monthlyAmount: previous.monthlyAmount, categories: previous.categories,
            version: previous.version, updatedAt: previous.updatedAt, canManage: canManageGroupCategories(current.role) };
    }

    const { expectedVersion, monthlyAmount, categories } = event.arguments;
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= MAX_YEN) {
        throw new Error("予算のバージョンが無効です。");
    }
    if (previous.version !== expectedVersion) throw new Error("BUDGET_VERSION_CONFLICT");
    if (monthlyAmount != null && !isYen(monthlyAmount)) throw new Error("月間予算は0以上の整数の円で指定してください。");
    if (!Array.isArray(categories) || categories.length > MAX_CATEGORIES) {
        throw new Error("カテゴリ別予算は97件以下で指定してください。");
    }
    const ids = new Set<string>();
    let total = 0;
    for (const item of categories) {
        if (!item || typeof item.categoryId !== "string" || !item.categoryId.trim() ||
            item.categoryId !== item.categoryId.trim() || ids.has(item.categoryId) || !isYen(item.amount)) {
            throw new Error("カテゴリ別予算はカテゴリごとに0以上の整数の円で指定してください。");
        }
        ids.add(item.categoryId);
        total += item.amount;
    }
    if (monthlyAmount != null && total > monthlyAmount) {
        throw new Error("カテゴリ別予算の合計が月間予算を超えています。");
    }

    // Keep existing archived allocations visible. Only additions and amount changes require ACTIVE.
    const previousAmounts = new Map(previous.categories.map((item) => [item.categoryId, item.amount]));
    const changed = categories.filter((item) => previousAmounts.get(item.categoryId) !== item.amount)
        .map((item) => item.categoryId);
    const updatedAt = new Date().toISOString();
    const next = { ...key, monthlyAmount: monthlyAmount ?? null, categories, version: expectedVersion + 1, updatedAt };
    const conditions = [
        ...activeMembershipConditions(tables, membership),
        ...activeCategoryConditions(tables.category, membership.groupId, changed),
    ];
    try {
        await dynamo.send(new TransactWriteCommand({
            TransactItems: [...conditions, {
                Put: {
                    TableName: tables.budget,
                    Item: { ...next, updatedByUserId: membership.userId },
                    ...(expectedVersion === 0
                        ? { ConditionExpression: "attribute_not_exists(groupId)" }
                        : {
                            ConditionExpression: "#version = :expectedVersion",
                            ExpressionAttributeNames: { "#version": "version" },
                            ExpressionAttributeValues: { ":expectedVersion": expectedVersion },
                        }),
                },
            }],
        }));
    } catch (error) {
        if (error instanceof Error && error.name === "TransactionCanceledException" &&
            "CancellationReasons" in error && Array.isArray(error.CancellationReasons) &&
            error.CancellationReasons[conditions.length]?.Code === "ConditionalCheckFailed") {
            throw new Error("BUDGET_VERSION_CONFLICT");
        }
        throw error;
    }
    return { ...next, canManage };
}
