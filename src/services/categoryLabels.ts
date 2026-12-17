export type GroupCategoryItem = { id: string; name: string; archived: boolean; color?: string | null };

export function formatCategoryLabel(
    categoryId: string | null | undefined,
    categories: readonly GroupCategoryItem[],
) {
    if (!categoryId || categoryId === "default") return "未分類";
    const category = categories.find(({ id }) => id === categoryId);
    if (!category) return "未分類";
    return category.archived ? category.name + "（アーカイブ済み）" : category.name;
}
