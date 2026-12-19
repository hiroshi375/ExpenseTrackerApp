import "../config/amplifyInit";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";

const client = generateClient<Schema>({ authMode: "userPool" });

export type GroupIncome = Schema["GroupIncomeItem"]["type"];
type CreateIncomeInput = Schema["createGroupIncome"]["args"];
type UpdateIncomeInput = Schema["updateGroupIncome"]["args"];

export const incomeCategoryLabels: Record<GroupIncome["category"], string> = {
    SALARY: "給与",
    SIDE_INCOME: "副収入",
    OTHER: "その他",
    UNCATEGORIZED: "未分類",
};

export function canEditIncome(item: GroupIncome, userId: string, role: string) {
    return item.createdByUserId === userId || role === "OWNER" || role === "ADMIN";
}

export class IncomeEditConflict extends Error {}

export async function loadGroupIncome(groupId: string, incomeId: string) {
    const { data, errors } = await client.queries.getGroupIncome({ groupId, incomeId });
    if (errors?.length || !data || data.groupId !== groupId || data.incomeId !== incomeId) {
        throw new Error("収入明細を取得できませんでした。");
    }
    return data;
}

export async function loadMonthlyGroupIncome(groupId: string, month: string, savedIncomeId?: string) {
    const items = new Map<string, GroupIncome>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
        const { data, errors } = await client.queries.listGroupIncome({ groupId, month, cursor });
        if (errors?.length || !data || !Array.isArray(data.items)) {
            throw new Error("月間の収入を取得できませんでした。");
        }
        for (const item of data.items) {
            if (!item || item.groupId !== groupId || !item.receivedOn.startsWith(month + "-")) {
                throw new Error("月間の収入を取得できませんでした。");
            }
            if ((items.get(item.incomeId)?.version ?? 0) < item.version) items.set(item.incomeId, item);
        }
        cursor = data.nextCursor ?? undefined;
        if (cursor && cursors.has(cursor)) throw new Error("月間の収入を取得できませんでした。");
        if (cursor) cursors.add(cursor);
    } while (cursor);

    // The date index can lag after a save. Read the confirmed row from its primary key.
    if (savedIncomeId) {
        const saved = await loadGroupIncome(groupId, savedIncomeId);
        if ((items.get(savedIncomeId)?.version ?? 0) <= saved.version) {
            items.delete(savedIncomeId);
            if (saved.receivedOn.startsWith(month + "-")) items.set(savedIncomeId, saved);
        }
    }

    return [...items.values()].sort((a, b) =>
        b.receivedOn.localeCompare(a.receivedOn) || b.incomeId.localeCompare(a.incomeId));
}

export async function createGroupIncome(input: CreateIncomeInput) {
    const { data, errors } = await client.mutations.createGroupIncome(input);
    if (errors?.length || !data || data.groupId !== input.groupId || data.incomeId !== input.incomeId) {
        throw new Error("収入を登録できませんでした。同じ入力内容で再試行してください。");
    }
    return data;
}

export async function updateGroupIncome(input: UpdateIncomeInput) {
    const { data, errors } = await client.mutations.updateGroupIncome(input);
    if (errors?.some(({ message }) => message.includes("Income has changed. Reload it before editing."))) {
        throw new IncomeEditConflict();
    }
    if (errors?.length || !data || data.groupId !== input.groupId || data.incomeId !== input.incomeId) {
        throw new Error("収入を更新できませんでした。権限を確認して再試行してください。");
    }
    return data;
}
