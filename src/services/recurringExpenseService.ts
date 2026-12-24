import "../config/amplifyInit";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";

const client = generateClient<Schema>({ authMode: "userPool" });
export type RecurringRule = Schema["RecurringExpenseRule"]["type"];
export type RecurringDraft = Schema["saveRecurringExpense"]["args"];
export type RecurringOccurrence = Schema["RecurringExpenseOccurrence"]["type"];

export async function listRecurringRules(groupId: string, cursor?: string) {
    const { data, errors } = await client.queries.listRecurringExpenses({ groupId, cursor });
    if (!data || errors?.length) throw new Error("定期支出を取得できませんでした。");
    return data;
}

export async function loadRecurringHistory(groupId: string, ruleId: string, cursor?: string) {
    const { data, errors } = await client.queries.listRecurringExpenseOccurrences({ groupId, ruleId, cursor });
    if (!data || errors?.length) throw new Error("発生済み明細を取得できませんでした。");
    return data;
}

export async function saveRecurringRule(draft: RecurringDraft) {
    const { data, errors } = await client.mutations.saveRecurringExpense(draft);
    if (!data || errors?.length) throw new Error("保存できませんでした。設定内容・カテゴリ・最新状態を確認してください。");
    return data;
}

export async function generateRecurringExpense(
    groupId: string,
    ruleId: string,
    periodDate: string,
): Promise<string> {
    const { data, errors } =
        await client.mutations.generateRecurringExpense({
            groupId,
            ruleId,
            periodDate,
        });

    if (!data || errors?.length) {
        throw new Error(
            "支出を生成できませんでした。発生日・設定内容・通信状態を確認してください。",
        );
    }

    return data;
}
