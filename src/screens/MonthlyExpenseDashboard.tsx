import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Card, IconButton, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { loadMonthlyExpenseSummary, type MonthlyExpenseSummary } from "../services/monthlyExpenseSummaryService";

type Props = NativeStackScreenProps<RootStackParamList, "MonthlyExpenseDashboard">;
type Result = { groupId: string; month: string; attempt: number; summary: MonthlyExpenseSummary | null };

const amountFormat = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 20 });
const yen = (amount: number) => amountFormat.format(amount) + "円";

function currentMonthInJapan() {
    return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

function shiftMonth(month: string, delta: number) {
    const [year, monthNumber] = month.split("-").map(Number);
    const next = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));
    return next.toISOString().slice(0, 7);
}

export default function MonthlyExpenseDashboard({ route }: Props) {
    const { groupId, groupName } = route.params;
    const { bottom } = useSafeAreaInsets();
    const [month, setMonth] = useState(currentMonthInJapan);
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState<Result>();
    const current = result?.groupId === groupId && result.month === month && result.attempt === attempt
        ? result : undefined;

    useFocusEffect(useCallback(() => {
        let active = true;
        setResult(undefined);
        loadMonthlyExpenseSummary(groupId, month).then(
            (summary) => { if (active) setResult({ groupId, month, attempt, summary }); },
            () => { if (active) setResult({ groupId, month, attempt, summary: null }); },
        );
        return () => { active = false; };
    }, [groupId, month, attempt]));

    const [year, monthNumber] = month.split("-").map(Number);
    const retry = () => setAttempt((value) => value + 1);
    return (
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottom + 16 }]}>
            <Text variant="titleMedium">{groupName}</Text>
            <View style={styles.monthRow}>
                <IconButton icon="chevron-left" accessibilityLabel="前の月"
                    disabled={month === "1000-01"} onPress={() => setMonth((value) => shiftMonth(value, -1))} />
                <Text variant="titleLarge" accessibilityLiveRegion="polite">{year}年{monthNumber}月</Text>
                <IconButton icon="chevron-right" accessibilityLabel="次の月"
                    disabled={month === "9999-12"} onPress={() => setMonth((value) => shiftMonth(value, 1))} />
            </View>

            {!current && <ActivityIndicator accessibilityLabel="月間の支出を読み込み中" />}
            {current?.summary === null && (
                <View style={styles.message}>
                    <Text accessibilityLiveRegion="polite">月間の支出を取得できませんでした。</Text>
                    <Button mode="outlined" onPress={retry}>再試行</Button>
                </View>
            )}
            {current?.summary && <MonthlyExpenseTotals summary={current.summary} />}
        </ScrollView>
    );
}

function MonthlyExpenseTotals({ summary }: { summary: MonthlyExpenseSummary }) {
    return (
        <>
            <Card mode="outlined">
                <Card.Content style={styles.totals}>
                    <Text variant="titleMedium">支出合計</Text>
                    <Text variant="headlineMedium">{yen(summary.totalAmount)}</Text>
                    <Text variant="bodyMedium">{summary.expenseCount}件</Text>
                </Card.Content>
            </Card>
            <Text variant="titleMedium">カテゴリ別内訳</Text>
            {summary.expenseCount === 0 ? (
                <Text>この月に支出はありません。</Text>
            ) : (
                <Card mode="outlined">
                    <Card.Content style={styles.breakdown}>
                        {summary.categories.map((category) => (
                            <View key={category.categoryId} style={styles.categoryRow}>
                                <Text variant="bodyLarge" style={styles.categoryName}>
                                    {category.name}{category.archived ? "（アーカイブ済み）" : ""}
                                </Text>
                                <View style={styles.categoryAmount}>
                                    <Text variant="titleMedium">{yen(category.amount)}</Text>
                                    <Text variant="bodySmall">{category.count}件</Text>
                                </View>
                            </View>
                        ))}
                    </Card.Content>
                </Card>
            )}
        </>
    );
}

const styles = StyleSheet.create({
    content: { padding: 16, gap: 16 },
    monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    message: { alignItems: "center", gap: 12 },
    totals: { gap: 4 },
    breakdown: { gap: 12 },
    categoryRow: { flexDirection: "row", alignItems: "center", gap: 12 },
    categoryName: { flex: 1 },
    categoryAmount: { alignItems: "flex-end" },
});
