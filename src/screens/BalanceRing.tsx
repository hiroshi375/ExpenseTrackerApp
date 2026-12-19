import { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { Card, Text, useTheme } from "react-native-paper";
import Svg, { Circle, Defs, LinearGradient, Stop } from "react-native-svg";
import type { summarizeHomeFinances } from "../services/homeFinances";

type Finances = ReturnType<typeof summarizeHomeFinances>;

const currency = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 20 });
const percentage = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 });
const yen = (value: number) => currency.format(value) + "円";

const SIZE = 224;
const CENTER = SIZE / 2;
const STROKE = 18;
const RADIUS = 88;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const palette = {
    surplus: { from: "#1F8A5B", to: "#7BE0AD", text: "#1F8A5B" },
    deficit: { from: "#D6334A", to: "#FF9A76", text: "#D6334A" },
    even: { from: "#6C7A89", to: "#B8C4CF", text: "#6C7A89" },
};

export default function BalanceRing({ finances }: { finances: Finances }) {
    const { colors, dark } = useTheme();
    const { income, expense, balance, expenseRatio } = finances;
    const tone = balance < 0 ? palette.deficit : balance > 0 ? palette.surplus : palette.even;
    const toneText = dark ? tone.to : tone.text;
    const state = balance < 0 ? "赤字" : balance > 0 ? "黒字" : "収支差額なし";
    const difference = (balance > 0 ? "＋" : balance < 0 ? "−" : "") + yen(Math.abs(balance));
    const progress = Math.min(1, Math.max(0, expenseRatio ?? 0));
    const ratioText = expenseRatio === null
        ? "収入に対する支出割合は未算出"
        : `収入に対する支出 ${percentage.format(expenseRatio * 100)}%`;

    const animated = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        const animation = Animated.timing(animated, {
            toValue: progress,
            duration: 800,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        });
        animation.start();
        return () => animation.stop();
    }, [animated, progress]);
    const dashOffset = animated.interpolate({ inputRange: [0, 1], outputRange: [CIRCUMFERENCE, 0] });
    const arcOpacity = progress === 0 ? 0 : 1;

    return (
        <Card mode="elevated" style={styles.card}>
            <Card.Content style={styles.content}>
                <Text variant="titleMedium">月間の収支</Text>
                <View
                    style={styles.ring}
                    accessible
                    accessibilityLabel={`${state} ${difference}。${ratioText}。収入 ${yen(income)}、支出 ${yen(expense)}`}
                >
                    <Svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
                        <Defs>
                            <LinearGradient id="ringGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                                <Stop offset="0" stopColor={tone.from} />
                                <Stop offset="1" stopColor={tone.to} />
                            </LinearGradient>
                        </Defs>
                        <Circle cx={CENTER} cy={CENTER} r={RADIUS} stroke={colors.surfaceVariant}
                            strokeWidth={STROKE} fill="none" />
                        <AnimatedCircle cx={CENTER} cy={CENTER} r={RADIUS} stroke={tone.to} strokeOpacity={0.22 * arcOpacity}
                            strokeWidth={STROKE + 12} strokeLinecap="round" fill="none"
                            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`} strokeDashoffset={dashOffset}
                            rotation={-90} origin={`${CENTER}, ${CENTER}`} />
                        <AnimatedCircle cx={CENTER} cy={CENTER} r={RADIUS} stroke="url(#ringGradient)" strokeOpacity={arcOpacity}
                            strokeWidth={STROKE} strokeLinecap="round" fill="none"
                            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`} strokeDashoffset={dashOffset}
                            rotation={-90} origin={`${CENTER}, ${CENTER}`} />
                    </Svg>
                    <View style={styles.center} pointerEvents="none">
                        <View style={[styles.badge, { backgroundColor: toneText + "22" }]}>
                            <Text variant="labelLarge" style={{ color: toneText }}>{state}</Text>
                        </View>
                        <Text variant="headlineMedium" style={[styles.amount, { color: toneText }]}
                            adjustsFontSizeToFit numberOfLines={1}>
                            {difference}
                        </Text>
                        <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>{ratioText}</Text>
                    </View>
                </View>
                <View style={styles.totals}>
                    <Total label="収入" value={yen(income)} />
                    <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />
                    <Total label="支出" value={yen(expense)} />
                </View>
            </Card.Content>
        </Card>
    );
}

function Total({ label, value }: { label: string; value: string }) {
    const { colors } = useTheme();
    return (
        <View style={styles.total}>
            <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>{label}</Text>
            <Text variant="titleMedium">{value}</Text>
        </View>
    );
}

const styles = StyleSheet.create({
    card: { borderRadius: 24 },
    content: { alignItems: "center", gap: 12, paddingVertical: 20 },
    ring: { width: SIZE, height: SIZE, alignItems: "center", justifyContent: "center" },
    center: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 4, paddingHorizontal: 44 },
    badge: { paddingHorizontal: 12, paddingVertical: 2, borderRadius: 999 },
    amount: { fontWeight: "700" },
    totals: { flexDirection: "row", alignItems: "center", alignSelf: "stretch", justifyContent: "space-around" },
    total: { alignItems: "center", gap: 2 },
    divider: { width: StyleSheet.hairlineWidth, height: 32 },
});
