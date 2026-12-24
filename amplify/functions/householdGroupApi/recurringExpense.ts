import { randomUUID } from "node:crypto";
import { GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions, normalizeExpenseDetails } from "./expenseWrite";
import { activeCategoryConditions, normalizeCategoryId } from "./groupCategories";
import { isRecurringDate, recurringToday, resolveRecurringDate } from "./recurringExpenseCalendar";

type Operation = "listRecurringExpenses" | "listRecurringExpenseOccurrences" | "saveRecurringExpense" | "generateRecurringExpense";
export type RecurringExpenseEvent = {
    [Name in Operation]: { fieldName: Name; identity: unknown; arguments: Schema[Name]["args"] };
}[Operation];
type Tables = { group: string; membership: string; recurring: string; transaction: string; category: string };
type Rule = Schema["RecurringExpenseRule"]["type"] & { groupId: string; key: string };
const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function handleRecurringExpense(event: RecurringExpenseEvent, issuer: string, tables: Tables) {
    const { identity, arguments: { groupId } } = event;
    const reader = createAuthorizationReader(tables.membership, tables.group);
    async function authorize() {
        const membership = await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
        if (membership.role !== "OWNER" && membership.role !== "ADMIN") throw new Error("Unauthorized.");
        return membership;
    }
    const membership = await authorize();

    if (event.fieldName === "listRecurringExpenses") {
        const { cursor } = event.arguments;
        if (cursor && !validId.test(cursor)) throw new Error("Invalid recurring expense cursor.");
        const page = await dynamo.send(new QueryCommand({
            TableName: tables.recurring,
            KeyConditionExpression: "groupId = :group AND begins_with(#key, :prefix)",
            ExpressionAttributeNames: { "#key": "key" },
            ExpressionAttributeValues: { ":group": groupId, ":prefix": "rule:" },
            ExclusiveStartKey: cursor ? { groupId, key: "rule:" + cursor.toLowerCase() } : undefined,
            ConsistentRead: true, Limit: 50,
        }));
        await authorize();
        return { items: page.Items ?? [], cursor: page.LastEvaluatedKey?.key.slice(5) };
    }
    const { ruleId: inputId } = event.arguments;
    if (!validId.test(inputId)) throw new Error("Invalid recurring expense ID.");
    const ruleId = inputId.toLowerCase();
    const key = "rule:" + ruleId;
    const get = async (rowKey: string) => (await dynamo.send(new GetCommand({
        TableName: tables.recurring, Key: { groupId, key: rowKey }, ConsistentRead: true,
    }))).Item;

    if (event.fieldName === "listRecurringExpenseOccurrences") {
        const { cursor } = event.arguments;
        if (cursor && !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(cursor)) {
            throw new Error("Invalid recurring expense occurrence cursor.");
        }
        const prefix = `occurrence:${ruleId}:`;
        const page = await dynamo.send(new QueryCommand({
            TableName: tables.recurring,
            KeyConditionExpression: "groupId = :group AND begins_with(#key, :prefix)",
            ExpressionAttributeNames: { "#key": "key" },
            ExpressionAttributeValues: { ":group": groupId, ":prefix": prefix },
            ExclusiveStartKey: cursor ? { groupId, key: prefix + cursor } : undefined,
            ConsistentRead: true, ScanIndexForward: false, Limit: 25,
        }));
        await authorize();
        return { items: page.Items ?? [], cursor: page.LastEvaluatedKey?.key.slice(prefix.length) };
    }

    if (event.fieldName === "saveRecurringExpense") {
        const { active, title, amount, storeName, paymentMethod, startDate, endDate, frequency, adjustment,
            businessDay, holidays, expectedRevision } = event.arguments;
        if (!isRecurringDate(startDate) || (endDate && (!isRecurringDate(endDate) || endDate < startDate)) ||
            !Number.isSafeInteger(amount) || amount <= 0 || !["WEEKLY", "MONTHLY", "YEARLY"].includes(frequency) ||
            !["FIXED", "PREVIOUS", "NEXT"].includes(adjustment) ||
            (businessDay != null && (frequency === "WEEKLY" || adjustment === "FIXED" ||
                !Number.isInteger(businessDay) || businessDay < 1 || businessDay > 23)) ||
            holidays.length > 366 || holidays.some((date) => !isRecurringDate(date)) ||
            (expectedRevision != null && (!Number.isInteger(expectedRevision) || expectedRevision < 1))) {
            throw new Error("定期支出の設定を確認してください。");
        }
        const details = normalizeExpenseDetails({
            title, amount, storeName, paymentMethod, transactionDate: startDate + "T00:00:00+09:00",
        });
        const current = await get(key) as Rule | undefined;
        if (current && current.frequency !== frequency) {
            throw new Error("頻度を変える場合は、停止して新しい設定を作成してください。");
        }
        const categoryId = normalizeCategoryId(event.arguments.categoryId);
        const item: Rule = { groupId, key, ruleId, revision: (expectedRevision ?? 0) + 1, active,
            title: details.title, amount, storeName: details.storeName, paymentMethod: details.paymentMethod,
            categoryId, startDate, endDate, frequency, adjustment, businessDay, holidays: [...new Set(holidays)].sort() };
        await dynamo.send(new TransactWriteCommand({ TransactItems: [
            ...activeMembershipConditions(tables, membership),
            ...(active ? activeCategoryConditions(tables.category, groupId, [categoryId]) : []),
            { Put: { TableName: tables.recurring, Item: item,
                ...(expectedRevision == null ? { ConditionExpression: "attribute_not_exists(groupId)" }
                    : { ConditionExpression: "revision = :revision", ExpressionAttributeValues: { ":revision": expectedRevision } }),
            } },
        ] }));
        return item;
    }

    const rule = await get(key) as Rule | undefined;
    if (!rule?.active) throw new Error("定期支出の設定が停止中、または見つかりません。");
    const occurrence = resolveRecurringDate(rule, event.arguments.periodDate);
    if (!occurrence || occurrence.scheduledDate > recurringToday()) throw new Error("発生日を確認してください。");
    const occurrenceKey = `occurrence:${ruleId}:${occurrence.period}`;
    const previous = await get(occurrenceKey);
    if (typeof previous?.expenseId === "string") return previous.expenseId;

    const id = randomUUID();
    const now = new Date().toISOString();
    const details = normalizeExpenseDetails({
        title: rule.title, amount: rule.amount, storeName: rule.storeName, paymentMethod: rule.paymentMethod,
        transactionDate: occurrence.scheduledDate + "T00:00:00+09:00",
    });
    try {
        await dynamo.send(new TransactWriteCommand({ TransactItems: [
            ...activeMembershipConditions(tables, membership),
            ...activeCategoryConditions(tables.category, groupId, [rule.categoryId]),
            { ConditionCheck: { TableName: tables.recurring, Key: { groupId, key },
                ConditionExpression: "revision = :revision AND active = :enabled",
                ExpressionAttributeValues: { ":revision": rule.revision, ":enabled": true } } },
            { Put: { TableName: tables.recurring, Item: { groupId, key: occurrenceKey, expenseId: id, ruleId, ...occurrence },
                ConditionExpression: "attribute_not_exists(groupId)" } },
            { Put: { TableName: tables.transaction, Item: {
                id, groupId, userId: membership.userId, createdByUserId: membership.userId,
                type: "expense", __typename: "Transaction", createdAt: now, updatedAt: now,
                categoryId: rule.categoryId, ...details,
            }, ConditionExpression: "attribute_not_exists(id)" } },
        ] }));
        return id;
    } catch (error) {
        // A competing invocation or a lost response may have already saved this occurrence.
        await authorize();
        const saved = await get(occurrenceKey);
        if (typeof saved?.expenseId === "string") return saved.expenseId;
        throw error;
    }
}
