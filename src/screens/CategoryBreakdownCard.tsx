import { StyleSheet, View } from "react-native";
import { Card, Text, useTheme } from "react-native-paper";
import Svg, { Circle, Path } from "react-native-svg";
import type { summarizeHomeFinances } from "../services/homeFinances";

type Category = ReturnType<typeof summarizeHomeFinances>["incomeCategories"][number];
type Kind = "income" | "expense";

const colorsByKind = {
    income: ["#5854A7", "#9276CA", "#39868C", "#CB7CA5", "#566BA1", "#8B9074"],
    expense: ["#BC5D48", "#BA8B3C", "#6E7EA2", "#538B74", "#A3679A", "#87786B"],
};
const currency = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 20 });
const percentage = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 });
const center = 44;
const radius = 42;

function point(angle: number) {
    return `${center + radius * Math.sin(angle)} ${center - radius * Math.cos(angle)}`;
}

export default function CategoryBreakdownCard({ kind, items }: {
    kind: Kind;
    items: readonly Category[];
}) {
    const { colors } = useTheme();
    const title = kind === "income" ? "収入のカテゴリ別内訳" : "支出のカテゴリ別内訳";
    const palette = colorsByKind[kind];
    const rows = [...items].sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id))
        .map((item, index) => ({ ...item, color: palette[index % palette.length] }));
    const total = rows.reduce((sum, row) => sum + row.amount, 0);
    const showPie = total > 0 && rows.every(({ amount }) => amount >= 0);
    let start = 0;

    return (
        <Card mode="outlined" style={styles.card}>
            <Card.Content style={styles.content}>
                <Text variant="titleMedium">{title}</Text>
                {rows.length === 0 ? <Text>この月の明細はありません。</Text> : (
                    <>
                        <View style={styles.layout}>
                            {showPie && (
                                <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                                    <Svg width={88} height={88} viewBox="0 0 88 88">
                                        {rows.filter(({ amount }) => amount > 0).map(({ id, amount, color }) => {
                                            if (amount === total) return <Circle key={id} cx={center} cy={center} r={radius} fill={color} />;
                                            const end = start + amount / total * (2 * Math.PI);
                                            const largeArc = end - start > Math.PI ? 1 : 0;
                                            const path = `M ${center} ${center} L ${point(start)} A ${radius} ${radius} 0 ${largeArc} 1 ${point(end)} Z`;
                                            start = end;
                                            return <Path key={id} d={path} fill={color} />;
                                        })}
                                    </Svg>
                                </View>
                            )}
                            <View style={styles.legend}>
                                {rows.map((row) => {
                                    const ratio = row.percentage === null ? "—" : percentage.format(row.percentage) + "%";
                                    const amount = currency.format(row.amount) + "円";
                                    return (
                                        <View key={row.id} style={styles.row} accessible accessibilityLabel={`${row.name}、${ratio}、${amount}`}>
                                            <View style={[styles.dot, { backgroundColor: row.color }]} />
                                            <Text variant="bodyMedium" style={styles.name}>{row.name}</Text>
                                            <Text variant="labelLarge" style={styles.values} numberOfLines={1}
                                                adjustsFontSizeToFit minimumFontScale={0.8}>
                                                {ratio}・{amount}
                                            </Text>
                                        </View>
                                    );
                                })}
                            </View>
                        </View>
                        {!showPie && <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>
                            {total === 0 && rows.every(({ amount }) => amount === 0) ? "合計が0円です。" : "内訳を円グラフで表示できません。"}
                        </Text>}
                    </>
                )}
            </Card.Content>
        </Card>
    );
}

const styles = StyleSheet.create({
    card: { borderRadius: 20 },
    content: { gap: 10 },
    layout: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
    legend: { flex: 1, gap: 6 },
    row: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    name: { flex: 1 },
    values: { textAlign: "right", flexShrink: 1, fontVariant: ["tabular-nums"] },
});
