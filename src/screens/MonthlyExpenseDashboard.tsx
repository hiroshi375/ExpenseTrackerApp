import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, IconButton, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { loadMonthlyGroupIncome, type GroupIncome } from "../services/groupIncomeService";
import { loadGroupMonthlyCashFlow, shiftMonth, type MonthlyCashFlow } from "../services/groupMonthlyCashFlowService";
import { getCurrentDateInJapan, summarizeHomeFinances } from "../services/homeFinances";
import { loadMonthlyExpenseSummary, type MonthlyExpenseSummary } from "../services/monthlyExpenseSummaryService";

import CategoryBreakdownCard from "./CategoryBreakdownCard";
import MonthlyBudgetPanel from "./MonthlyBudgetPanel";
import MonthlyCashFlowChart from "./MonthlyCashFlowChart";

const loadDashboardExpenses = (groupId: string, month: string) => loadMonthlyExpenseSummary(groupId, month, true);

type Props = NativeStackScreenProps<RootStackParamList, "MonthlyExpenseDashboard">;

function useDashboardResult<T>(groupId: string, month: string, load: (groupId: string, month: string) => Promise<T>) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState<{ groupId: string; month: string; attempt: number; data: T | null }>();
    useFocusEffect(useCallback(() => {
        let active = true;
        setResult(undefined);
        void load(groupId, month).then(
            (data) => { if (active) setResult({ groupId, month, attempt, data }); },
            () => { if (active) setResult({ groupId, month, attempt, data: null }); },
        );
        return () => { active = false; };
    }, [groupId, month, attempt, load]));
    return {
        data: result?.groupId === groupId && result.month === month && result.attempt === attempt ? result.data : undefined,
        retry: () => setAttempt((value) => value + 1),
    };
}

export default function MonthlyExpenseDashboard({ route, navigation }: Props) {
    const { groupId, groupName } = route.params;
    const { bottom } = useSafeAreaInsets();
    const currentMonth = getCurrentDateInJapan().slice(0, 7);
    const [selection, setSelection] = useState(() => ({ month: currentMonth, endMonth: currentMonth }));
    const { month, endMonth } = selection;
    const trend = useDashboardResult<MonthlyCashFlow[]>(groupId, endMonth, loadGroupMonthlyCashFlow);
    const expense = useDashboardResult<MonthlyExpenseSummary>(groupId, month, loadDashboardExpenses);
    const income = useDashboardResult<GroupIncome[]>(groupId, month, loadMonthlyGroupIncome);
    const finances = expense.data ? summarizeHomeFinances(expense.data, income.data ?? [], groupId) : undefined;
    const expenseTotal = expense.data?.totalAmount ?? 0;
    const expenseUsers = expense.data?.users?.map(({ name, amount }, index) => ({
        id: String(index),
        name,
        amount,
        percentage: expenseTotal === 0 ? null : amount / expenseTotal * 100,
    }));
    const [year, monthNumber] = month.split("-").map(Number);
    const moveMonth = (delta: number) => setSelection((value) => {
        const next = shiftMonth(value.month, delta);
        return { month: next, endMonth: next };
    });

    return (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingBottom: bottom + 16 }]}>
            <View style={styles.groupRow}>
                <Text variant="titleMedium" style={styles.groupName}>{groupName}</Text>
                <Button mode="outlined" onPress={() => navigation.navigate("HouseholdGroupManagement", {
                    returnTo: "MonthlyExpenseDashboard",
                })}>グループ切替</Button>
            </View>
            <View style={styles.monthRow}>
                <IconButton icon="chevron-left" accessibilityLabel="前の月"
                    disabled={month === "1000-01"} onPress={() => moveMonth(-1)} />
                <Text variant="titleLarge" accessibilityLiveRegion="polite">{year}年{monthNumber}月</Text>
                <IconButton icon="chevron-right" accessibilityLabel="次の月"
                    disabled={month === "9999-12"} onPress={() => moveMonth(1)} />
            </View>

            <DashboardStatus data={trend.data} label="月別の収支" retry={trend.retry} />
            {trend.data && (
                <MonthlyCashFlowChart rows={trend.data} selectedMonth={month} currentMonth={currentMonth}
                    onSelectMonth={(selected) => setSelection((value) => ({ ...value, month: selected }))} />
            )}
            <DashboardStatus data={expense.data} label="月間の支出" retry={expense.retry} />
            {expense.data && <MonthlyBudgetPanel key={groupId + "/" + month} groupId={groupId} summary={expense.data} />}
            <DashboardStatus data={income.data} label="月間の収入" retry={income.retry} />
            {finances && income.data && <CategoryBreakdownCard kind="income" items={finances.incomeCategories} />}
            {finances && <CategoryBreakdownCard kind="expense" items={finances.expenseCategories} />}
            {expenseUsers && <CategoryBreakdownCard kind="expense" title="支出の利用者別内訳" items={expenseUsers} />}
        </ScrollView>
    );
}

function DashboardStatus({ data, label, retry }: { data: unknown; label: string; retry: () => void }) {
    if (data === undefined) return <ActivityIndicator accessibilityLabel={label + "を読み込み中"} />;
    if (data !== null) return null;
    return (
        <View style={styles.message}>
            <Text accessibilityLiveRegion="polite">{label}を取得できませんでした。</Text>
            <Button mode="outlined" onPress={retry}>再試行</Button>
        </View>
    );
}

const styles = StyleSheet.create({
    content: { padding: 16, gap: 16 },
    groupRow: { flexDirection: "row", alignItems: "center", gap: 12 },
    groupName: { flex: 1 },
    monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    message: { alignItems: "center", gap: 12 },
});
