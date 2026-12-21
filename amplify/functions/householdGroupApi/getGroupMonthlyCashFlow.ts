import { QueryCommand, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import { INCOME_DATE_INDEX } from "../../data/incomeIndexes";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { getMonthInJapan, getMonthRange, readGroupExpensesInRange } from "./getMonthlyGroupExpenseSummary";

export type MonthlyCashFlowEvent = {
    fieldName: "getGroupMonthlyCashFlow";
    identity: unknown;
    arguments: Schema["getGroupMonthlyCashFlow"]["args"];
};

export async function getGroupMonthlyCashFlow(
    { identity, arguments: { groupId, startMonth, endMonth } }: MonthlyCashFlowEvent,
    issuer: string,
    tables: { membership: string; group: string; income: string; transaction: string },
) {
    const reader = createAuthorizationReader(tables.membership, tables.group);
    await requireActiveHouseholdMembership(identity, groupId, issuer, reader);

    const { start } = getMonthRange(startMonth);
    const { end } = getMonthRange(endMonth);
    const firstMonth = new Date(startMonth + "-01T00:00:00.000Z");
    const months = new Map<string, { income: number; expense: number }>();
    for (let offset = 0; offset < 12; offset++) {
        const date = new Date(firstMonth);
        date.setUTCMonth(date.getUTCMonth() + offset);
        const month = date.toISOString().slice(0, 7);
        months.set(month, { income: 0, expense: 0 });
        if (month === endMonth) break;
    }
    if (start >= end || !months.has(endMonth)) {
        throw new Error("Select a range of one to twelve months in chronological order.");
    }

    // Compare civil dates in the income index. "." sorts immediately after the "-"
    // that follows YYYY-MM in every dateIncomeKey, including the last month's keys.
    let cursor: QueryCommandInput["ExclusiveStartKey"];
    const seen = new Set<string>();
    do {
        const page = await dynamo.send(new QueryCommand({
            TableName: tables.income,
            IndexName: INCOME_DATE_INDEX,
            KeyConditionExpression: "groupId = :groupId AND dateIncomeKey BETWEEN :first AND :last",
            ExpressionAttributeValues: {
                ":groupId": groupId,
                ":first": startMonth + "-",
                ":last": endMonth + ".",
            },
            ProjectionExpression: "groupId, incomeId, receivedOn, amount",
            ExclusiveStartKey: cursor,
            Limit: 50,
        }));
        for (const row of page.Items ?? []) {
            if (row.groupId !== groupId || seen.has(row.incomeId)) continue;
            const total = months.get(row.receivedOn.slice(0, 7));
            if (!total) continue;
            if (!Number.isSafeInteger(row.amount) || row.amount < 1) throw new Error("Invalid income amount.");
            seen.add(row.incomeId);
            total.income += row.amount;
        }
        cursor = page.LastEvaluatedKey;
    } while (cursor);

    for await (const { date, amount } of readGroupExpensesInRange(tables.transaction, groupId, { start, end })) {
        const month = getMonthInJapan(date);
        const total = months.get(month);
        if (total) total.expense += amount;
    }

    await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
    return [...months].map(([month, { income, expense }]) => ({ month, income, expense, balance: income - expense }));
}
