import "../config/amplifyInit";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { canReviewGroupExpenses } from "../../amplify/data/expenseReviewRoles";
import type { Schema } from "../../amplify/data/resource";
import { loadCurrentHouseholdGroupSelection } from "./currentHouseholdGroupService";

const client = generateClient<Schema>({ authMode: "userPool" });
export type PendingApprovalList =
    | { status: "no-group" | "forbidden" }
    | { status: "ready"; groupName: string; readOnly: boolean; items: Schema["GroupExpenseListItem"]["type"][] };

export async function loadSelectedGroupPendingApprovals(): Promise<PendingApprovalList> {
    const { userId } = await getCurrentUser();
    const { groups, currentGroupId } = await loadCurrentHouseholdGroupSelection();
    const group = groups.find(({ groupId }) => groupId === currentGroupId);
    if (!group) return { status: "no-group" };
    if (!canReviewGroupExpenses(group.role)) return { status: "forbidden" };

    const items = new Map<string, Schema["GroupExpenseListItem"]["type"]>();
    const cursors = new Set<string>();
    let nextId: string | null | undefined;
    let readOnly = false;
    do {
        const { data, errors } = await client.queries.listGroupPendingApprovals({ groupId: group.groupId, nextId });
        if (!data || errors?.length) throw new Error("承認待ちの経費を取得できませんでした。");
        for (const item of data.items) items.set(item.id, item);
        readOnly ||= data.readOnly;
        nextId = data.nextId;
        if (nextId) {
            if (cursors.has(nextId)) throw new Error("承認待ちの続きを取得できませんでした。");
            cursors.add(nextId);
        }
    } while (nextId);

    if ((await getCurrentUser()).userId !== userId) throw new Error("利用者が切り替わりました。");
    return {
        status: "ready",
        groupName: group.name,
        readOnly,
        items: [...items.values()].sort((a, b) => Date.parse(b.transactionDate) - Date.parse(a.transactionDate)),
    };
}
