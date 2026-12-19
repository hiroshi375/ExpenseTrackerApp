import { incomeCategoryLabels, type GroupIncome } from "./groupIncomeService";
import type { MonthlyExpenseSummary } from "./monthlyExpenseSummaryService";

type CategoryAmount = { id: string; name: string; amount: number };

export function getCurrentDateInJapan() {
    return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function summarizeHomeFinances(
    expenses: MonthlyExpenseSummary,
    groupIncome: readonly GroupIncome[],
    groupId: string,
) {
    const incomeByCategory = new Map<GroupIncome["category"], number>();
    for (const item of groupIncome) {
        if (item.groupId !== groupId || !item.receivedOn.startsWith(expenses.month + "-")) continue;
        incomeByCategory.set(item.category, (incomeByCategory.get(item.category) ?? 0) + item.amount);
    }
    const incomeCategories: CategoryAmount[] = [...incomeByCategory].map(([id, amount]) => ({
        id, name: incomeCategoryLabels[id], amount,
    }));
    const income = incomeCategories.reduce((sum, item) => sum + item.amount, 0);
    const expense = expenses.totalAmount;
    const expenseCategories = expenses.categories.map((item) => ({
        id: item.categoryId,
        name: item.name + (item.archived ? "（アーカイブ済み）" : ""),
        amount: item.amount,
    }));
    return {
        income,
        expense,
        balance: income - expense,
        expenseRatio: income > 0 ? expense / income : null,
        incomeCategories: addPercentages(incomeCategories, income),
        expenseCategories: addPercentages(expenseCategories, expense),
    };
}

function addPercentages(items: CategoryAmount[], total: number) {
    return items.map((item) => ({ ...item, percentage: total === 0 ? null : item.amount / total * 100 }));
}
