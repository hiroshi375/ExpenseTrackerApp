import { Pressable, StyleSheet, View } from "react-native";
import { Card, Text, useTheme } from "react-native-paper";
import Svg, { Circle, Line, Polyline, Rect } from "react-native-svg";
import type { MonthlyCashFlow } from "../services/groupMonthlyCashFlowService";

import { financeChartColors } from "./financeChartColors";

const width = 300;
const height = 132;
const yen = (value: number) => value.toLocaleString("ja-JP", { maximumFractionDigits: 20 }) + "円";

export default function MonthlyCashFlowChart({ rows, selectedMonth, currentMonth, onSelectMonth }: {
    rows: readonly MonthlyCashFlow[];
    selectedMonth: string;
    currentMonth: string;
    onSelectMonth: (month: string) => void;
}) {
    const { colors } = useTheme();
    const selected = rows.find(({ month }) => month === selectedMonth);
    const values = rows.flatMap(({ income, expense, balance }) => [income, expense, balance]);
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values);
    const y = (amount: number) => 8 + (max - amount) / (max - min || 1) * (height - 16);
    const zero = y(0);
    const step = width / rows.length;
    const x = (index: number) => (index + 0.5) * step;
    const slot = Math.min(step * 0.28, 20);
    const points = rows.map(({ balance }, index) => `${x(index)},${y(balance)}`).join(" ");

    return (
        <Card mode="outlined">
            <Card.Content style={styles.content}>
                <Text variant="titleMedium">月ごとの収支推移</Text>
                <View style={styles.legend}>
                    <Text><Text style={{ color: financeChartColors.income }}>■</Text> 収入</Text>
                    <Text><Text style={{ color: financeChartColors.expense }}>■</Text> 支出</Text>
                    <Text>━ 収支差</Text>
                    <Text variant="bodySmall">破線 0円</Text>
                </View>
                <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
                    accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <Line x1={0} x2={width} y1={zero} y2={zero} stroke={colors.outline} strokeDasharray="3 3" />
                    {rows.map(({ month, income, expense }, index) => (
                        <CashFlowBars key={month} x={x(index)} slot={slot} zero={zero}
                            incomeY={y(income)} expenseY={y(expense)} incomeColor={financeChartColors.income} expenseColor={financeChartColors.expense} />
                    ))}
                    <Polyline points={points} stroke={colors.onSurface} strokeWidth={2} fill="none" />
                    {rows.map(({ month, balance }, index) => (
                        <Circle key={month} cx={x(index)} cy={y(balance)} r={month === selectedMonth ? 4 : 2.5}
                            fill={colors.onSurface} />
                    ))}
                </Svg>
                <View style={styles.months}>
                    {rows.map(({ month, income, expense, balance }) => (
                        <Pressable key={month} style={[styles.month, month === selectedMonth && { backgroundColor: colors.secondaryContainer }]}
                            accessibilityRole="button" accessibilityState={{ selected: month === selectedMonth }}
                            accessibilityLabel={`${month}、収入${yen(income)}、支出${yen(expense)}、収支差${yen(balance)}${month === currentMonth ? "、集計途中" : ""}`}
                            onPress={() => onSelectMonth(month)}>
                            <Text variant="labelMedium">{Number(month.slice(5))}月</Text>
                        </Pressable>
                    ))}
                </View>
                {selected && (
                    <View style={styles.legend} accessibilityLiveRegion="polite">
                        <Text>{selected.month.replace("-", "年")}月{selected.month === currentMonth ? "（集計途中）" : ""}</Text>
                        <Text>収入 {yen(selected.income)}</Text>
                        <Text>支出 {yen(selected.expense)}</Text>
                        <Text style={{ color: selected.balance < 0 ? colors.error : colors.onSurface }}>
                            {selected.balance < 0 ? "赤字" : selected.balance > 0 ? "黒字" : "収支差"} {yen(Math.abs(selected.balance))}
                        </Text>
                    </View>
                )}
            </Card.Content>
        </Card>
    );
}

function CashFlowBars({ x, slot, zero, incomeY, expenseY, incomeColor, expenseColor }: {
    x: number; slot: number; zero: number; incomeY: number; expenseY: number; incomeColor: string; expenseColor: string;
}) {
    return (
        <>
            <Rect x={x - slot - 1} y={Math.min(zero, incomeY)} width={slot} height={Math.abs(zero - incomeY)} fill={incomeColor} />
            <Rect x={x + 1} y={Math.min(zero, expenseY)} width={slot} height={Math.abs(zero - expenseY)} fill={expenseColor} />
        </>
    );
}

const styles = StyleSheet.create({
    content: { gap: 8 },
    legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 4 },
    months: { flexDirection: "row" },
    month: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 10 },
});
