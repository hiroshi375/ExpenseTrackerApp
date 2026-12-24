import "../config/amplifyInit";
import { generateClient } from "aws-amplify/data";

import type { Schema } from "../../amplify/data/resource";

const client = generateClient<Schema>({
    authMode: "userPool",
});

type CreateHouseholdGroupInput = {
    name: string;
    displayName?: string | null;
};

export async function createHouseholdGroup({
    name,
    displayName,
}: CreateHouseholdGroupInput) {
    const trimmedName = name.trim();

    if (!trimmedName) {
        throw new Error("グループ名を入力してください。");
    }

    const { data: groupId, errors } = await client.mutations.createHouseholdGroupWithOwner({
        name: trimmedName,
        displayName: displayName?.trim() || undefined,
    });

    if (errors?.length || !groupId) {
        throw new Error("家計簿グループの作成に失敗しました。");
    }

    return groupId;
}

export async function renameHouseholdGroup(groupId: string, name: string) {
    const { data, errors } = await client.mutations.renameHouseholdGroup({ groupId, name });

    if (errors?.length || data !== groupId) {
        throw new Error("グループ名を変更できませんでした。");
    }
}

export type HouseholdGroupListItem = {
    groupId: string;
    name: string;
    role: "OWNER" | "ADMIN" | "APPROVER" | "MEMBER";
    memberStatus: "ACTIVE";
};

/**
 * 現在ログインしているユーザーが所属する
 * ACTIVEな家計簿グループを取得する
 */
export async function listHouseholdGroupsForUser(
    userId: string,
): Promise<HouseholdGroupListItem[]> {
    const memberships: Schema["GroupMember"]["type"][] = [];
    let nextToken: string | null | undefined;

    do {
        const result = await client.models.GroupMember.list({
            filter: { userId: { eq: userId }, status: { eq: "ACTIVE" } },
            authMode: "userPool",
            nextToken,
        });

        if (result.errors?.length) {
            throw new Error("所属グループの取得に失敗しました。");
        }

        memberships.push(...result.data);
        nextToken = result.nextToken;
    } while (nextToken);

    const groups = await Promise.all(
        memberships.map(async (membership) => {
            const groupResult = await client.models.HouseholdGroup.get(
                {
                    groupId: membership.groupId,
                },
                {
                    authMode: "userPool",
                },
            );

            if (groupResult.errors?.length) {
                if (groupResult.errors.every(({ message, errorType }) =>
                    errorType === "Unauthorized" || /^Not Authorized to access getHouseholdGroup\b/.test(message),
                )) return null;
                throw new Error("家計簿グループの取得に失敗しました。");
            }

            if (groupResult.data?.status !== "ACTIVE" ||
                membership.status !== "ACTIVE" || !membership.role) {
                return null;
            }

            return {
                groupId: groupResult.data.groupId,
                name: groupResult.data.name,
                role: membership.role,
                memberStatus: membership.status,
            } satisfies HouseholdGroupListItem;
        }),
    );

    return groups
        .filter((group): group is HouseholdGroupListItem => group !== null)
        .sort((a, b) => a.name.localeCompare(b.name, "ja"));
}
