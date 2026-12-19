import { parseExpenseFilterDate } from "./calendarDate";
import { resolveExpenseCategory, type GroupCategoryItem } from "./categoryLabels";

export { normalizeExpenseFilterDateInput, parseExpenseFilterDate } from "./calendarDate";

type SearchableExpense = {
    title: string;
    storeName?: string | null;
    transactionDate: string;
    categoryId?: string | null;
};

export type ExpenseSearchFilters = {
    keyword?: string;
    fromDate?: string;
    toDate?: string;
    categoryId?: string;
};

const jstOffset = 9 * 60 * 60 * 1000;

function japaneseDateTime(timestamp: string) {
    const shifted = new Date(Date.parse(timestamp) + jstOffset);
    return Number.isFinite(shifted.getTime()) ? shifted.toISOString() : undefined;
}

export function formatExpenseDateInJapan(timestamp: string) {
    const date = japaneseDateTime(timestamp);
    return date ? date.slice(0, 16).replace("T", " ") : "日付不明";
}

export function validateExpenseDateRange(filters: Pick<ExpenseSearchFilters, "fromDate" | "toDate">) {
    const fromDate = parseExpenseFilterDate(filters.fromDate);
    const toDate = parseExpenseFilterDate(filters.toDate);
    if (fromDate && toDate && fromDate > toDate) {
        throw new Error("終了日は開始日以降を指定してください。");
    }
    return { fromDate, toDate };
}

function normalizeSearchText(value: string) {
    return value.normalize("NFKC").toLowerCase().trim();
}

export function filterGroupExpenses<T extends SearchableExpense>(
    expenses: readonly T[],
    filters: ExpenseSearchFilters,
    categories: readonly GroupCategoryItem[] | null,
) {
    const keyword = normalizeSearchText(filters.keyword ?? "");
    const { fromDate, toDate } = validateExpenseDateRange(filters);

    const categoriesById = categories === null ? null : new Map(categories.map((item) => [item.id, item]));
    const { categoryId } = filters;
    const items = expenses.filter((expense) => {
        if (keyword && !normalizeSearchText(expense.title).includes(keyword) &&
            !normalizeSearchText(expense.storeName ?? "").includes(keyword)) return false;

        if (fromDate || toDate) {
            const date = japaneseDateTime(expense.transactionDate)?.slice(0, 10);
            if (!date || (fromDate && date < fromDate) || (toDate && date > toDate)) return false;
        }

        if (categoryId && categoriesById) {
            const category = resolveExpenseCategory(expense.categoryId, (id) => categoriesById.get(id));
            return (category?.id ?? "default") === categoryId;
        }
        return true;
    });

    return { items, categoryFilterUnavailable: Boolean(categoryId && categoriesById === null) };
}
