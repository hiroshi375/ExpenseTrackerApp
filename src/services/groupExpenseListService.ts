import "../config/amplifyInit";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";

import type { Schema } from "../../amplify/data/resource";
import { loadCurrentHouseholdGroupSelection } from "./currentHouseholdGroupService";

const client = generateClient<Schema>({ authMode: "userPool" });

export async function listSelectedGroupExpenses() {
    const { userId } = await getCurrentUser();
    const { currentGroupId, groups } = await loadCurrentHouseholdGroupSelection();
    const group = groups.find(({ groupId }) => groupId === currentGroupId);
    if (!group) {
        return { group: null, items: [] };
    }

    const items = await listGroupExpenseItems(group.groupId);
    if ((await getCurrentUser()).userId !== userId) {
        throw new Error("利用者が切り替わりました。");
    }
    return { group, items };
}

export async function listGroupExpenseItems(groupId: string) {
    const { userId } = await getCurrentUser();
    const items = new Map<string, Schema["GroupExpenseListItem"]["type"]>();
    let nextId: string | null | undefined;

    do {
        const { data, errors } = await client.queries.listGroupExpenses({
            groupId,
            nextId,
        });
        if (!data || errors?.length) {
            throw new Error("支出一覧を取得できませんでした。");
        }
        for (const item of data.items) {
            items.set(item.id, item);
        }
        nextId = data.nextId;
    } while (nextId);

    if ((await getCurrentUser()).userId !== userId) {
        throw new Error("利用者が切り替わりました。");
    }

    return Array.from(items.values()).sort((a, b) =>
        Date.parse(b.transactionDate) - Date.parse(a.transactionDate));
}
