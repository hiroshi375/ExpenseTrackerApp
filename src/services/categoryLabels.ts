export type GroupCategoryItem = { id: string; name: string; archived: boolean; color?: string | null };

export function resolveExpenseCategory(
    categoryId: string | null | undefined,
    findCategory: (id: string) => GroupCategoryItem | undefined,
) {
    return categoryId && categoryId !== "default" ? findCategory(categoryId) : undefined;
}

export function formatCategoryLabel(
    categoryId: string | null | undefined,
    categories: readonly GroupCategoryItem[],
) {
    const category = resolveExpenseCategory(categoryId, (id) => categories.find((item) => item.id === id));
    if (!category) return "未分類";
    return category.archived ? category.name + "（アーカイブ済み）" : category.name;
}
