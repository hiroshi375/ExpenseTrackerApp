import "../config/amplifyInit";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";

const client = generateClient<Schema>({ authMode: "userPool" });
export type MonthlyBudget = Schema["GroupMonthlyBudget"]["type"];
export class BudgetVersionConflict extends Error {}

export async function loadGroupMonthlyBudget(groupId: string, month: string) {
    const { data, errors } = await client.queries.getGroupMonthlyBudget({ groupId, month });
    if (errors?.length || !data || data.groupId !== groupId || data.month !== month) {
        throw new Error("予算を取得できませんでした。");
    }
    return data;
}

export async function saveGroupMonthlyBudget(input: Schema["saveGroupMonthlyBudget"]["args"]) {
    const { data, errors } = await client.mutations.saveGroupMonthlyBudget(input);
    if (errors?.some(({ message }) => message === "BUDGET_VERSION_CONFLICT")) {
        throw new BudgetVersionConflict();
    }
    if (errors?.length || !data || data.groupId !== input.groupId || data.month !== input.month) {
        throw new Error("予算を保存できませんでした。");
    }
    return data;
}
