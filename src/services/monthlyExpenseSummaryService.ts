import "../config/amplifyInit";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";

const client = generateClient<Schema>({ authMode: "userPool" });

export type MonthlyExpenseSummary = Schema["MonthlyGroupExpenseSummary"]["type"];

export async function loadMonthlyExpenseSummary(groupId: string, month: string, includeUsers = false) {
    const { data, errors } = await client.queries.getMonthlyGroupExpenseSummary(includeUsers ? { groupId, month, includeUsers } : { groupId, month });
    if (errors?.length || !data || data.month !== month) {
        throw new Error("月間の支出を取得できませんでした。");
    }
    return data;
}
