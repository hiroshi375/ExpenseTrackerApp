import AsyncStorage from "@react-native-async-storage/async-storage";
import { getCurrentUser } from "aws-amplify/auth";

import { listHouseholdGroupsForUser } from "./householdGroupService";

const KEY_PREFIX = "expense-tracker-current-household-group-id:";
let pendingSelection: Promise<unknown> = Promise.resolve();

function resolveSelection(requestedGroupId?: string) {
    // 同時に復元・切り替えが走っても、古い確認結果で選択を上書きしない。
    const currentUser = getCurrentUser();
    const result = Promise.all([pendingSelection, currentUser]).then(async ([, { userId }]) => {
        if ((await getCurrentUser()).userId !== userId) {
            throw new Error("利用者が切り替わりました。");
        }
        const key = KEY_PREFIX + userId;
        const [savedGroupId, groups] = await Promise.all([
            AsyncStorage.getItem(key),
            listHouseholdGroupsForUser(userId),
        ]);

        if ((await getCurrentUser()).userId !== userId) {
            throw new Error("利用者が切り替わりました。");
        }

        let currentGroupId = savedGroupId;
        const selectionWasInvalid = savedGroupId !== null &&
            !groups.some((group) => group.groupId === savedGroupId);

        if (selectionWasInvalid) {
            await AsyncStorage.removeItem(key);
            currentGroupId = null;
        }

        if (requestedGroupId !== undefined &&
            groups.some((group) => group.groupId === requestedGroupId)) {
            await AsyncStorage.setItem(key, requestedGroupId);
            currentGroupId = requestedGroupId;
        }

        if ((await getCurrentUser()).userId !== userId) {
            throw new Error("利用者が切り替わりました。");
        }

        return { groups, currentGroupId };
    });
    pendingSelection = Promise.all([pendingSelection, result.catch(() => undefined)]);
    return result;
}

export function loadCurrentHouseholdGroupSelection() {
    return resolveSelection();
}

export async function getCurrentHouseholdGroupId(): Promise<string | null> {
    return (await loadCurrentHouseholdGroupSelection()).currentGroupId;
}

export function setCurrentHouseholdGroupId(groupId: string) {
    return resolveSelection(groupId);
}
