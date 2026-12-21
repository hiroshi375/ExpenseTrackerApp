import "../config/amplifyInit";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";

const client = generateClient<Schema>({ authMode: "userPool" });
export type MonthlyCashFlow = Schema["GroupMonthlyCashFlow"]["type"];

export function shiftMonth(month: string, delta: number) {
    const [year, monthNumber] = month.split("-").map(Number);
    return new Date(Date.UTC(year, monthNumber - 1 + delta, 1)).toISOString().slice(0, 7);
}

export async function loadGroupMonthlyCashFlow(groupId: string, endMonth: string) {
    const startMonth = endMonth < "1000-06" ? "1000-01" : shiftMonth(endMonth, -5);
    const { data, errors } = await client.queries.getGroupMonthlyCashFlow({ groupId, startMonth, endMonth });
    const expected: string[] = [];
    for (let month = startMonth; month <= endMonth; month = shiftMonth(month, 1)) {
        expected.push(month);
        if (month === endMonth) break;
    }
    if (errors?.length || !data || data.length !== expected.length || data.some((row, index) =>
        !row || row.month !== expected[index] || ![row.income, row.expense, row.balance].every(Number.isFinite)
    )) {
        throw new Error("月別の収支を取得できませんでした。");
    }
    return data;
}
