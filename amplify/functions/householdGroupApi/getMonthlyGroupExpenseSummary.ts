import { BatchGetCommand, QueryCommand, type BatchGetCommandInput } from "@aws-sdk/lib-dynamodb";
import { TRANSACTION_GROUP_INDEX } from "../../data/transactionIndexes";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";

export type MonthlySummaryEvent = {
    fieldName: "getMonthlyGroupExpenseSummary";
    identity: unknown;
    arguments: Schema["getMonthlyGroupExpenseSummary"]["args"];
};

type CategoryTotal = { amount: number; count: number };
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const UNCATEGORIZED = "default";

function getMonthRange(month: string) {
    const match = /^([1-9]\d{3})-(0[1-9]|1[0-2])$/.exec(month);
    if (!match) throw new Error("Month must be YYYY-MM.");
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    return {
        start: Date.UTC(year, monthIndex, 1) - JST_OFFSET_MS,
        end: Date.UTC(year, monthIndex + 1, 1) - JST_OFFSET_MS,
    };
}

async function batchRead(
    table: string,
    keys: { id: string }[],
    projection: string,
    names: Record<string, string>,
) {
    let request: NonNullable<BatchGetCommandInput["RequestItems"]> = {
        [table]: { Keys: keys, ConsistentRead: true, ProjectionExpression: projection, ExpressionAttributeNames: names },
    };
    const items = [];
    for (let attempt = 0; attempt < 4; attempt++) {
        const result = await dynamo.send(new BatchGetCommand({ RequestItems: request }));
        items.push(...(result.Responses?.[table] ?? []));
        if (!result.UnprocessedKeys?.[table]?.Keys?.length) return items;
        request = result.UnprocessedKeys;
        await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
    }
    throw new Error("Monthly expense summary is temporarily unavailable.");
}

export async function getMonthlyGroupExpenseSummary(
    { identity, arguments: { groupId, month } }: MonthlySummaryEvent,
    issuer: string,
    tables: { membership: string; group: string; category: string; transaction: string },
) {
    const reader = createAuthorizationReader(tables.membership, tables.group);
    await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
    const { start, end } = getMonthRange(month);
    const totals = new Map<string, CategoryTotal>();
    const seen = new Set<string>();
    let cursor: Record<string, string> | undefined;
    do {
        const page = await dynamo.send(new QueryCommand({
            TableName: tables.transaction,
            IndexName: TRANSACTION_GROUP_INDEX,
            KeyConditionExpression: "groupId = :groupId",
            ExpressionAttributeValues: { ":groupId": groupId },
            ProjectionExpression: "id",
            ExclusiveStartKey: cursor,
            Limit: 50,
        }));
        cursor = page.LastEvaluatedKey as typeof cursor;
        const ids = (page.Items ?? []).map(({ id }) => id as string);
        const keys = [...new Set(ids)].filter((id) => !seen.has(id)).map((id) => ({ id }));
        if (!keys.length) continue;
        for (const { id } of keys) seen.add(id);
        const rows = await batchRead(tables.transaction, keys,
            "id, groupId, #type, deletedAt, amount, transactionDate, categoryId", { "#type": "type" });
        for (const row of rows) {
            if (row.groupId !== groupId || row.type !== "expense" || row.deletedAt !== undefined) continue;
            const date = Date.parse(row.transactionDate);
            if (!Number.isFinite(date)) throw new Error("Invalid transaction date.");
            if (date < start || date >= end) continue;
            if (typeof row.amount !== "number" || !Number.isFinite(row.amount)) throw new Error("Invalid expense amount.");
            const categoryId = typeof row.categoryId === "string" && row.categoryId.trim() ? row.categoryId : UNCATEGORIZED;
            const total = totals.get(categoryId) ?? { amount: 0, count: 0 };
            totals.set(categoryId, { amount: total.amount + row.amount, count: total.count + 1 });
        }
    } while (cursor);

    const assigned = [...totals.keys()].filter((id) => id !== UNCATEGORIZED);
    const categories = [];
    const uncategorized = totals.get(UNCATEGORIZED) ?? { amount: 0, count: 0 };
    for (let index = 0; index < assigned.length; index += 50) {
        const keys = assigned.slice(index, index + 50).map((id) => ({ id }));
        const rows = await batchRead(tables.category, keys, "id, groupId, #name, #status",
            { "#name": "name", "#status": "status" });
        const byId = new Map(rows.filter((row) =>
            row.groupId === groupId && typeof row.name === "string" &&
            (row.status === "ACTIVE" || row.status === "ARCHIVED"),
        ).map((row) => [row.id, row]));
        for (const { id } of keys) {
            const total = totals.get(id)!;
            const category = byId.get(id);
            if (category) {
                categories.push({ categoryId: id, name: category.name, archived: category.status === "ARCHIVED", ...total });
            } else {
                uncategorized.amount += total.amount;
                uncategorized.count += total.count;
            }
        }
    }
    if (uncategorized.count) {
        categories.push({ categoryId: UNCATEGORIZED, name: "未分類", archived: false, ...uncategorized });
    }
    categories.sort((a, b) => b.amount - a.amount || a.categoryId.localeCompare(b.categoryId));
    await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
    return {
        month,
        categories,
        totalAmount: categories.reduce((sum, item) => sum + item.amount, 0),
        expenseCount: categories.reduce((sum, item) => sum + item.count, 0),
    };
}
