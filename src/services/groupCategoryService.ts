import "../config/amplifyInit";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";
import type { GroupCategoryItem } from "./categoryLabels";

const client = generateClient<Schema>({ authMode: "userPool" });

export async function listGroupCategories(groupId: string) {
    const items: GroupCategoryItem[] = [];
    let canManage = false;
    let nextId: string | undefined;
    do {
        const result = await client.queries.listGroupCategories({ groupId, nextId });
        if (result.errors?.length || !result.data) {
            throw new Error("カテゴリを取得できませんでした。");
        }
        items.push(...result.data.items);
        canManage = result.data.canManage;
        nextId = result.data.nextId ?? undefined;
    } while (nextId);
    return { items: items.sort((a, b) => a.name.localeCompare(b.name, "ja")), canManage };
}

export async function saveGroupCategory(groupId: string, name: string, color: string | null, categoryId?: string) {
    const result = categoryId
        ? await client.mutations.updateGroupCategory({ categoryId, groupId, name, color })
        : await client.mutations.createGroupCategory({ groupId, name, color });
    if (result.errors?.length || !result.data) throw new Error("カテゴリを保存できませんでした。");
}

export async function changeCategoryArchiveStatus(groupId: string, category: GroupCategoryItem) {
    const input = { groupId, categoryId: category.id };
    const result = category.archived
        ? await client.mutations.restoreGroupCategory(input)
        : await client.mutations.archiveGroupCategory(input);
    if (result.errors?.length || result.data !== category.id) {
        throw new Error("カテゴリの状態を変更できませんでした。");
    }
}
