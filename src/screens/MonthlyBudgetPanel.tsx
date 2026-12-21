import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Card, Text, TextInput, useTheme } from "react-native-paper";
import { listGroupCategories } from "../services/groupCategoryService";
import type { GroupCategoryItem } from "../services/categoryLabels";
import { BudgetVersionConflict, loadGroupMonthlyBudget, saveGroupMonthlyBudget, type MonthlyBudget } from "../services/groupMonthlyBudgetService";
import type { MonthlyExpenseSummary } from "../services/monthlyExpenseSummaryService";

import { financeChartColors } from "./financeChartColors";

const numberFormat = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 20 });
const yen = (value: number) => numberFormat.format(value) + "円";
const uncategorized = "default";

type Draft = { version: number; monthly: string; categories: Record<string, string> };

function editBudget(budget: MonthlyBudget): Draft {
    return {
        version: budget.version,
        monthly: budget.monthlyAmount?.toString() ?? "",
        categories: Object.fromEntries(budget.categories.map(({ categoryId, amount }) => [categoryId, String(amount)])),
    };
}

function parseAmount(value: string) {
    const normalized = value.normalize("NFKC").trim();
    if (!normalized) return null;
    if (!/^\d+$/.test(normalized) || Number(normalized) > 2_147_483_647) {
        throw new Error("予算は0以上の整数の円で入力してください。");
    }
    return Number(normalized);
}

export default function MonthlyBudgetPanel({ groupId, summary }: { groupId: string; summary: MonthlyExpenseSummary }) {
    const { month } = summary;
    const { colors } = useTheme();
    const [budget, setBudget] = useState<MonthlyBudget | null>();
    const [categories, setCategories] = useState<GroupCategoryItem[] | null>();
    const [draft, setDraft] = useState<Draft>();
    const [error, setError] = useState("");
    const [conflict, setConflict] = useState(false);
    const [latest, setLatest] = useState<MonthlyBudget | null>();
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const loadGeneration = useRef(0);

    const reload = useCallback(() => {
        const generation = ++loadGeneration.current;
        setBudget(undefined);
        setCategories(undefined);
        void loadGroupMonthlyBudget(groupId, month).then(
            (data) => { if (generation === loadGeneration.current) setBudget(data); },
            () => { if (generation === loadGeneration.current) setBudget(null); },
        );
        void listGroupCategories(groupId).then(
            ({ items }) => { if (generation === loadGeneration.current) setCategories(items); },
            () => { if (generation === loadGeneration.current) setCategories(null); },
        );
    }, [groupId, month]);
    useEffect(() => {
        reload();
        const pendingLoads = loadGeneration;
        return () => { pendingLoads.current++; };
    }, [reload]);

    const loadLatest = async () => {
        const generation = loadGeneration.current;
        setLatest(undefined);
        try {
            const current = await loadGroupMonthlyBudget(groupId, month);
            if (generation === loadGeneration.current) {
                setLatest(current);
                setBudget(current);
            }
        } catch {
            if (generation === loadGeneration.current) setLatest(null);
        }
    };

    const save = async () => {
        if (!draft || savingRef.current || !budget?.canManage || conflict) return;
        let input: Parameters<typeof saveGroupMonthlyBudget>[0];
        try {
            const monthlyAmount = parseAmount(draft.monthly);
            const allocations = Object.entries(draft.categories).flatMap(([categoryId, value]) => {
                const amount = parseAmount(value);
                return amount === null ? [] : [{ categoryId, amount }];
            });
            if (allocations.length > 97) throw new Error("カテゴリ別予算は97件以下で指定してください。");
            if (monthlyAmount !== null && allocations.reduce((sum, row) => sum + row.amount, 0) > monthlyAmount) {
                throw new Error("カテゴリ別予算の合計が月間予算を超えています。");
            }
            input = { groupId, month, expectedVersion: draft.version, monthlyAmount, categories: allocations };
        } catch (error) {
            setError(error instanceof Error ? error.message : "入力内容を確認してください。");
            return;
        }

        const generation = loadGeneration.current;
        setError("");
        savingRef.current = true;
        setSaving(true);
        try {
            const saved = await saveGroupMonthlyBudget(input);
            if (generation === loadGeneration.current) {
                setBudget(saved);
                setDraft(undefined);
            }
        } catch (error) {
            if (generation !== loadGeneration.current) return;
            if (error instanceof BudgetVersionConflict) {
                setConflict(true);
                void loadLatest();
            } else {
                setError("予算を保存できませんでした。権限やカテゴリの状態を確認して再試行してください。");
            }
        } finally {
            savingRef.current = false;
            if (generation === loadGeneration.current) setSaving(false);
        }
    };

    const labels = new Map(summary.categories.map((category) => [category.categoryId, category]));
    for (const item of categories ?? []) labels.set(item.id, { ...item, categoryId: item.id, amount: 0, count: 0 });
    labels.delete(uncategorized);
    labels.set(uncategorized, { categoryId: uncategorized, name: "未分類", archived: false, amount: 0, count: 0 });
    const actual = new Map(summary.categories.map((row) => [row.categoryId, row]));
    const allocations = new Map(budget?.categories.map(({ categoryId, amount }) => [categoryId, amount]));
    const comparisonIds = [...new Set([...actual.keys(), ...allocations.keys()])]
        .sort((a, b) => Number(a === uncategorized) - Number(b === uncategorized));
    const planned = Array.from(allocations.values()).reduce((sum, amount) => sum + amount, 0);
    const label = (id: string) => {
        const item = labels.get(id);
        return (item?.name ?? "参照できないカテゴリ") + (item?.archived ? "（アーカイブ済み）" : "");
    };

    return (
        <>
            <Card mode="outlined">
                <Card.Content style={styles.content}>
                    <Text variant="titleMedium">月間予算</Text>
                    <BudgetAmounts amount={budget?.monthlyAmount} actual={summary.totalAmount}
                        budgetLoading={budget === undefined} budgetError={budget === null} />
                    <Text variant="bodySmall">支出 {summary.expenseCount}件</Text>
                    {budget?.monthlyAmount != null && (
                        <>
                            <Text>カテゴリ別予算の合計 {yen(planned)}</Text>
                            <Text>カテゴリに未配分の予算 {yen(budget.monthlyAmount - planned)}</Text>
                            <Text variant="bodySmall">月間予算のうち、カテゴリに振り分けていない金額です。</Text>
                        </>
                    )}
                    {budget === undefined && <ActivityIndicator accessibilityLabel="予算を読み込み中" />}
                    {(budget === null || categories === null) && !draft && (
                        <View>
                            {categories === null && <Text>カテゴリを取得できませんでした。</Text>}
                            <Button onPress={reload}>予算・カテゴリを再取得</Button>
                        </View>
                    )}
                    {budget?.canManage && categories && !draft && (
                        <Button mode="outlined" onPress={() => {
                            setDraft(editBudget(budget)); setError(""); setConflict(false);
                        }}>予算を編集</Button>
                    )}
                </Card.Content>
            </Card>

            {draft && (
                <Card mode="outlined">
                    <Card.Content style={styles.content}>
                        <Text variant="titleMedium">予算の設定</Text>
                        <Text>円単位で入力してください。空欄は予算未設定です。</Text>
                        {conflict && (
                            <View style={styles.content} accessibilityLiveRegion="polite">
                                <Text>他の端末で予算が更新されました。入力は保持されています。</Text>
                                {latest === undefined && <ActivityIndicator accessibilityLabel="最新の予算を確認中" />}
                                {latest === null && <Button onPress={loadLatest}>最新の予算を再取得</Button>}
                                {latest && (
                                    <>
                                        <Text>最新の予算を比較欄に表示しました。</Text>
                                        {latest.canManage && (
                                            <Button onPress={() => { setDraft(editBudget(latest)); setConflict(false); }}>
                                                最新の予算で編集し直す
                                            </Button>
                                        )}
                                    </>
                                )}
                            </View>
                        )}
                        <TextInput mode="outlined" label="月間予算（円）" value={draft.monthly}
                            editable={!saving && !conflict} keyboardType="number-pad"
                            onChangeText={(monthly) => setDraft({ ...draft, monthly })} />
                        {Array.from(labels.keys()).filter((id) =>
                            (!labels.get(id)?.archived && (id === uncategorized || categories?.some((item) => item.id === id))) ||
                            draft.categories[id] !== undefined,
                        ).map((id) => (
                            <View key={id}>
                                <TextInput mode="outlined" label={label(id) + "（円）"} value={draft.categories[id] ?? ""}
                                    editable={!saving && !conflict && !labels.get(id)?.archived}
                                    keyboardType="number-pad"
                                    onChangeText={(amount) => setDraft({ ...draft, categories: { ...draft.categories, [id]: amount } })} />
                                {labels.get(id)?.archived && draft.categories[id] && (
                                    <Button disabled={saving || conflict} onPress={() =>
                                        setDraft({ ...draft, categories: { ...draft.categories, [id]: "" } })
                                    }>このカテゴリの予算を外す</Button>
                                )}
                            </View>
                        ))}
                        {error !== "" && <Text accessibilityLiveRegion="polite">{error}</Text>}
                        <Button mode="contained" onPress={save} loading={saving}
                            disabled={saving || conflict || !budget?.canManage}>予算を保存</Button>
                        <Button disabled={saving} onPress={() => { setDraft(undefined); setConflict(false); }}>編集を閉じる</Button>
                    </Card.Content>
                </Card>
            )}

            <Text variant="titleMedium">カテゴリ別予算と実績</Text>
            {comparisonIds.length === 0 && <Text>この月のカテゴリ別予算・支出はありません。</Text>}
            {comparisonIds.length > 0 && (
                <Card mode="outlined">
                    <Card.Content style={styles.content}>
                        {comparisonIds.map((id) => (
                            <View key={id} style={[styles.categorySection, { borderColor: colors.outlineVariant }]}>
                                <Text variant="titleSmall">■ {label(id)}</Text>
                                <Text variant="bodySmall">支出 {actual.get(id)?.count ?? 0}件</Text>
                                <BudgetAmounts amount={allocations.get(id)} actual={actual.get(id)?.amount ?? 0}
                                    budgetLoading={budget === undefined} budgetError={budget === null} />
                            </View>
                        ))}
                    </Card.Content>
                </Card>
            )}
        </>
    );
}

function BudgetAmounts({ amount, actual, budgetLoading, budgetError }: {
    amount?: number | null; actual: number; budgetLoading: boolean; budgetError: boolean;
}) {
    const { colors } = useTheme();
    const balance = amount == null ? undefined : amount - actual;
    const budget = budgetLoading || budgetError ? null : amount;
    const min = Math.min(0, actual);
    const max = Math.max(0, actual, budget ?? 0);
    const span = max - min || 1;
    const budgetLabel = budgetError ? "予算を取得できませんでした。" : budgetLoading ? "予算を読み込み中"
        : budget == null ? "予算未設定" : "予算 " + yen(budget);
    const axis = `${-min / span * 100}%` as const;
    return (
        <View style={styles.comparison}>
            <Text>{budgetLabel}</Text>
            {budget != null && (
                <View style={[styles.track, { backgroundColor: colors.surfaceVariant }]}>
                    <View style={[styles.bar, { left: axis, width: `${budget / span * 100}%`,
                        backgroundColor: colors.outline }]} />
                </View>
            )}
            <Text>実績 {yen(actual)}</Text>
            <View style={[styles.track, { backgroundColor: colors.surfaceVariant }]}>
                <View style={[styles.bar, { left: actual < 0 ? 0 : axis, width: `${Math.abs(actual) / span * 100}%`,
                    backgroundColor: balance !== undefined && balance < 0 ? colors.error : financeChartColors.expense }]} />
            </View>
            {balance !== undefined && (
                <Text style={{ color: balance < 0 ? colors.error : colors.onSurface }}>
                    {`${balance < 0 ? "超過" : "残額"} ${yen(Math.abs(balance))}`}
                </Text>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    content: { gap: 10 },
    comparison: { gap: 4 },
    categorySection: { gap: 6, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 },
    track: { height: 8, borderRadius: 4, overflow: "hidden" },
    bar: { position: "absolute", top: 0, bottom: 0 },
});
