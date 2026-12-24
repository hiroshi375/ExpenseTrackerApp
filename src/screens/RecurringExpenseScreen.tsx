import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { randomUUID } from "expo-crypto";
import { useCallback, useRef, useState } from "react";
import { Alert, Keyboard, ScrollView, StyleSheet } from "react-native";
import { ActivityIndicator, Button, Card, SegmentedButtons, Text, TextInput } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
    isRecurringDate,
    nextRecurringDate,
    recurringToday,
    resolveRecurringDate,
} from "../../amplify/functions/householdGroupApi/recurringExpenseCalendar";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { loadCurrentHouseholdGroupSelection } from "../services/currentHouseholdGroupService";
import { useGroupCategories } from "../services/useGroupCategories";
import {
    listRecurringRules,
    loadRecurringHistory,
    saveRecurringRule,
    generateRecurringExpense,
    type RecurringOccurrence,
    type RecurringRule,
} from "../services/recurringExpenseService";
import { normalizeExpenseFilterDateInput } from "../services/calendarDate";
import CalendarDatePicker from "./CalendarDatePicker";
import CategoryPicker from "./CategoryPicker";

type Editor = Omit<RecurringRule, "amount" | "holidays" | "businessDay"> & {
    amount: string; holidays: string; businessDay: string; useBusinessDay: boolean;
};
type GenerationEditor = {
    rule: RecurringRule;
    periodDate: string;
};

const newEditor = (): Editor => ({
    ruleId: randomUUID(), revision: 0, active: true, title: "", amount: "", storeName: "",
    paymentMethod: "現金", categoryId: "default", startDate: recurringToday(), endDate: "",
    frequency: "MONTHLY", adjustment: "FIXED", holidays: "", businessDay: "1", useBusinessDay: false,
});
function edit(rule: RecurringRule): Editor {
    return { ...rule, amount: String(rule.amount), holidays: rule.holidays.join("\n"),
        businessDay: String(rule.businessDay ?? 1), useBusinessDay: rule.businessDay != null };
}
function nextLabel(rule: RecurringRule, occurrences?: RecurringOccurrence[]) {
    if (!rule.active) return "停止中";
    try {
        let since = recurringToday();
        const dates = new Set(occurrences?.map((item) => item.scheduledDate));
        let next = nextRecurringDate(rule, since);
        while (next && dates.has(next)) {
            since = new Date(Date.parse(next + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
            next = nextRecurringDate(rule, since);
        }
        return next ? `次回予定 ${next}` : "予定なし";
    } catch {
        return "祝日データの更新待ち";
    }
}

// Convert a selected date into the nominal date accepted by the existing API.
function resolveGenerationPeriod(rule: RecurringRule, selected: string) {
    if (!isRecurringDate(selected)) return;
    const [year, month] = selected.split("-").map(Number);
    const [, anchorMonth, anchorDay] = rule.startDate.split("-").map(Number);
    let periodDate: string;
    if (rule.frequency === "WEEKLY") {
        const date = new Date(selected + "T00:00:00Z");
        const anchor = new Date(rule.startDate + "T00:00:00Z");
        date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7
            + (anchor.getUTCDay() + 6) % 7);
        periodDate = date.toISOString().slice(0, 10);
    } else {
        const targetMonth = rule.frequency === "YEARLY" ? anchorMonth : month;
        const last = new Date(Date.UTC(year, targetMonth, 0)).getUTCDate();
        periodDate = new Date(Date.UTC(year, targetMonth - 1,
            rule.businessDay != null ? 1 : Math.min(anchorDay, last)))
            .toISOString().slice(0, 10);
    }
    const occurrence = resolveRecurringDate(rule, periodDate);
    return occurrence ? { periodDate, ...occurrence } : undefined;
}

export default function RecurringExpenseScreen({ route, navigation }: NativeStackScreenProps<RootStackParamList, "RecurringExpenses">) {
    const { groupId } = route.params;
    const { bottom } = useSafeAreaInsets();
    const [access, setAccess] = useState<string | null>();
    const [rules, setRules] = useState<RecurringRule[]>([]);
    const [cursor, setCursor] = useState<string>();
    const [editor, setEditor] = useState<Editor>();
    const [generation, setGeneration] =
        useState<GenerationEditor>();
    const [generationCalendar, setGenerationCalendar] =
        useState(false);
    const [generatedExpenseId, setGeneratedExpenseId] =
        useState<string>();
    const [history, setHistory] = useState<{ ruleId: string; items: RecurringOccurrence[]; cursor?: string }>();
    const [busy, setBusy] = useState(false);
    const [calendar, setCalendar] = useState<"startDate" | "endDate">();
    const [notice, setNotice] = useState("");
    const running = useRef(false);
    const scroll = useRef<ScrollView>(null);
    const categories = useGroupCategories(access ? groupId : undefined);

    useFocusEffect(useCallback(() => {
        let live = true;
        setAccess(undefined);
        setNotice("");
        async function init() {
            const selection = await loadCurrentHouseholdGroupSelection();
            const group = selection.currentGroupId === groupId ? selection.groups.find((item) => item.groupId === groupId) : undefined;
            if (!live) return;
            if (!group || (group.role !== "OWNER" && group.role !== "ADMIN")) {
                setAccess(null);
                return;
            }
            setAccess(group.name);
            const page = await listRecurringRules(groupId);
            if (live) { setRules(page.items); setCursor(page.cursor ?? undefined); }
        }
        init().catch(() => { if (live) { setAccess((value) => value ?? null); setNotice("定期支出を取得できませんでした。"); } });
        return () => { live = false; };
    }, [groupId]));

    async function run(action: () => Promise<void>) {
        if (running.current || !access) return;
        running.current = true;
        setBusy(true);
        setNotice("");
        try { await action(); }
        catch (error) { setNotice(error instanceof Error ? error.message : "処理できませんでした。"); }
        finally { running.current = false; setBusy(false); }
    }

    function persist(value: Editor, active: boolean) {
        void run(async () => {
            const { revision, useBusinessDay, amount: raw, businessDay: ordinal, holidays: text, ...fields } = value;
            const startDate = normalizeExpenseFilterDateInput(fields.startDate);
            const endDate = normalizeExpenseFilterDateInput(fields.endDate ?? "");
            const missing = [["件名", fields.title], ["金額", raw], ["店舗名", fields.storeName], ["支払方法", fields.paymentMethod]]
                .filter(([, field]) => !field.trim()).map(([label]) => label);
            if (missing.length) throw new Error(`${missing.join("・")}を入力してください。`);
            const amount = Number(raw);
            const businessDay = useBusinessDay ? Number(ordinal) : undefined;
            const holidays = text.split(/[\s,、]+/u).filter(Boolean);
            if (!/^\d+$/.test(raw) || !Number.isSafeInteger(amount) || amount < 1 ||
                !isRecurringDate(startDate) || (endDate && (!isRecurringDate(endDate) || endDate < startDate)) ||
                (businessDay != null && (!Number.isInteger(businessDay) || businessDay < 1 || businessDay > 23)) ||
                holidays.some((date) => !isRecurringDate(date))) {
                throw new Error("金額・日付・稼働日の入力を確認してください。");
            }
            const saved = await saveRecurringRule({
                ...fields, groupId, amount, active, businessDay, holidays, startDate, endDate: endDate || null,
                expectedRevision: revision || undefined,
            });
            setRules((old) => old.some((rule) => rule.ruleId === saved.ruleId)
                ? old.map((rule) => rule.ruleId === saved.ruleId ? saved : rule) : [saved, ...old]);
            setEditor(undefined);
            setNotice(active ? "定期支出を保存しました。" : "定期支出を停止しました。");
        });
    }

    function historyPage(ruleId: string, next?: string) {
        void run(async () => {
            const page = await loadRecurringHistory(groupId, ruleId, next);
            setHistory((old) => ({ ruleId, items: next && old?.ruleId === ruleId ? [...old.items, ...page.items] : page.items,
                cursor: page.cursor ?? undefined }));
        });
    }

    function update(fields: Partial<Editor>) {
        setEditor((old) => old && { ...old, ...fields });
    }

    function openGeneration(rule: RecurringRule) {
        if (!rule.active || running.current || editor || generation) return;
        setNotice("");
        setGeneratedExpenseId(undefined);
        setGenerationCalendar(false);
        setGeneration({ rule, periodDate: recurringToday() });
        scroll.current?.scrollTo({ y: 0, animated: true });
    }

    function closeGeneration() {
        setGeneration(undefined);
        setGenerationCalendar(false);
        setNotice("");
    }

    function confirmGeneration() {
        if (!generation || running.current || !access) return;
        const { rule } = generation;
        const selected = normalizeExpenseFilterDateInput(generation.periodDate);
        if (!isRecurringDate(selected)) {
            setNotice("対象日を正しく入力してください。");
            return;
        }
        let occurrence: ReturnType<typeof resolveGenerationPeriod>;
        try {
            occurrence = resolveGenerationPeriod(rule, selected);
        } catch {
            setNotice("発生日を計算できませんでした。祝日データや設定を確認してください。");
            return;
        }
        if (!rule.active || !occurrence) {
            setNotice("指定期間は生成対象外です。");
            return;
        }
        if (occurrence.scheduledDate > recurringToday()) {
            setNotice("発生日が到来していない支出は生成できません。");
            return;
        }
        const { periodDate, period, scheduledDate } = occurrence;
        Alert.alert("支出の生成確認", [
            `件名：${rule.title}`,
            `金額：${rule.amount.toLocaleString("ja-JP")}円`,
            `店舗名：${rule.storeName}`,
            `支払方法：${rule.paymentMethod}`,
            `対象期間：${period}`,
            `発生日：${scheduledDate}`,
            "同一期間の生成済み明細は再利用されます。通常支出として登録済みの場合は重複する可能性があります。",
        ].join("\n"), [
            { text: "キャンセル", style: "cancel" },
            { text: "生成する", onPress: () => void run(async () => {
                // Read all rule pages to detect changes since confirmation.
                let next: string | undefined;
                let latest: RecurringRule | undefined;
                do {
                    const page = await listRecurringRules(groupId, next);
                    latest = page.items.find((item) => item.ruleId === rule.ruleId);
                    next = page.cursor ?? undefined;
                } while (!latest && next);
                if (!latest?.active || latest.revision !== rule.revision) {
                    setGeneration(undefined);
                    setGenerationCalendar(false);
                    const page = await listRecurringRules(groupId);
                    setRules(page.items);
                    setCursor(page.cursor ?? undefined);
                    throw new Error("設定が変更されました。最新の設定で確認し直してください。");
                }
                const expenseId = await generateRecurringExpense(groupId, rule.ruleId, periodDate);
                setGeneratedExpenseId(expenseId);
                setGeneration(undefined);
                setGenerationCalendar(false);
                try {
                    const page = await loadRecurringHistory(groupId, rule.ruleId);
                    setHistory({ ruleId: rule.ruleId, items: page.items, cursor: page.cursor ?? undefined });
                    setNotice("支出の生成処理が完了しました。");
                } catch {
                    setNotice("生成処理は完了しましたが、発生済み明細の再取得に失敗しました。");
                }
            }) },
        ]);
    }

    if (access === undefined) return <ActivityIndicator style={styles.loading} />;
    if (!access) return <Text style={styles.loading}>{notice || "定期支出を管理できるのは選択中のグループのオーナーと管理者です。"}</Text>;
    return (
        <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingBottom: 16 + bottom }]}>
            <Text variant="titleLarge">{access}</Text>
            {!editor && !generation && !!notice && <Text accessibilityLiveRegion="polite">{notice}</Text>}
            {busy && <ActivityIndicator accessibilityLabel="定期支出の処理中" />}
            {generatedExpenseId && !generation && !editor && (
                <Button mode="outlined" icon="receipt" disabled={busy}
                    onPress={() => navigation.navigate("ExpenseCreate", { expenseId: generatedExpenseId })}>
                    生成した支出を開く
                </Button>
            )}
            {generation && (
                <Card mode="outlined"><Card.Content style={styles.section}>
                    <Text variant="titleMedium">支出を生成</Text>
                    <Text>{generation.rule.title}　{generation.rule.amount.toLocaleString("ja-JP")}円</Text>
                    <TextInput label="対象日" placeholder="例 20270101" keyboardType="numbers-and-punctuation"
                        value={generation.periodDate} disabled={busy}
                        onChangeText={(periodDate) => setGeneration((old) => old && {
                            ...old, periodDate: normalizeExpenseFilterDateInput(periodDate),
                        })}
                        right={<TextInput.Icon icon="calendar" disabled={busy} accessibilityLabel="対象日のカレンダー"
                            onPress={() => { Keyboard.dismiss(); setGenerationCalendar(true); }} />} />
                    {generationCalendar && <CalendarDatePicker label="対象日を選択"
                        value={generation.periodDate} onDismiss={() => setGenerationCalendar(false)}
                        onSelect={(periodDate) => {
                            setGeneration((old) => old && { ...old, periodDate });
                            setGenerationCalendar(false);
                        }} />}
                    <Text variant="bodySmall">対象日を含む週（月曜始まり）・月・年の支出を生成します。実際の発生日は設定から計算されます。</Text>
                    <Text variant="bodySmall">通常支出として登録済みの場合は重複にご注意ください。</Text>
                    {!!notice && <Text accessibilityRole="alert">{notice}</Text>}
                    <Button mode="contained" loading={busy} disabled={busy}
                        onPress={() => { Keyboard.dismiss(); confirmGeneration(); }}>生成内容を確認</Button>
                    <Button disabled={busy} onPress={closeGeneration}>キャンセル</Button>
                </Card.Content></Card>
            )}
            {editor ? (
                <Card mode="outlined"><Card.Content style={styles.section}>
                    <Text variant="titleMedium">{editor.revision ? "定期支出を変更" : "定期支出を作成"}</Text>
                    <TextInput label="件名" value={editor.title} onChangeText={(title) => update({ title })} />
                    <TextInput label="金額（円）" keyboardType="number-pad" value={editor.amount} onChangeText={(amount) => update({ amount })} />
                    <TextInput label="店舗名" value={editor.storeName} onChangeText={(storeName) => update({ storeName })} />
                    <TextInput label="支払方法" value={editor.paymentMethod} onChangeText={(paymentMethod) => update({ paymentMethod })} />
                    <CategoryPicker value={editor.categoryId} items={categories.items} onChange={(categoryId) => update({ categoryId })} />
                    <Text variant="titleSmall">繰り返し</Text>
                    <SegmentedButtons value={editor.frequency} onValueChange={(frequency) =>
                        update({ frequency, ...(frequency === "WEEKLY" ? { useBusinessDay: false } : {}) })}
                        buttons={[{ value: "WEEKLY", label: "毎週" }, { value: "MONTHLY", label: "毎月" }, { value: "YEARLY", label: "毎年" }]
                            .map((item) => ({ ...item, disabled: busy || editor.revision > 0 }))} />
                    <TextInput label="開始日" placeholder="例 20270101" keyboardType="numbers-and-punctuation"
                        value={editor.startDate}
                        onChangeText={(startDate) => update({ startDate: normalizeExpenseFilterDateInput(startDate) })}
                        right={<TextInput.Icon icon="calendar" accessibilityLabel="開始日のカレンダー"
                            onPress={() => { Keyboard.dismiss(); setCalendar("startDate"); }} />} />
                    <TextInput label="終了日（任意）" placeholder="例 20271231" keyboardType="numbers-and-punctuation"
                        value={editor.endDate ?? ""}
                        onChangeText={(endDate) => update({ endDate: normalizeExpenseFilterDateInput(endDate) })}
                        right={<TextInput.Icon icon="calendar" accessibilityLabel="終了日のカレンダー"
                            onPress={() => { Keyboard.dismiss(); setCalendar("endDate"); }} />} />
                    {calendar && <CalendarDatePicker label={calendar === "startDate" ? "開始日を選択" : "終了日を選択"}
                        value={editor[calendar] ?? ""} onDismiss={() => setCalendar(undefined)}
                        onSelect={(value) => update({ [calendar]: value })} />}
                    <Text variant="bodySmall">固定日は開始日の曜日・日・月日を繰り返します。毎年1月2日なら開始日を1月2日に設定します。</Text>
                    <SegmentedButtons value={editor.useBusinessDay ? "nth" : "fixed"} onValueChange={(value) =>
                        update({ useBusinessDay: value === "nth", adjustment: value === "nth" ? "NEXT" : "FIXED" })}
                        buttons={[{ value: "fixed", label: "固定日" },
                            { value: "nth", label: "第n稼働日", disabled: busy || editor.frequency === "WEEKLY" }]} />
                    {editor.useBusinessDay ? (
                        <TextInput label="第何稼働日（1〜23）" keyboardType="number-pad" value={editor.businessDay}
                            onChangeText={(businessDay) => update({ businessDay })} />
                    ) : (
                        <>
                            <Text variant="titleSmall">予定日が休業日の場合</Text>
                            <SegmentedButtons value={editor.adjustment} onValueChange={(adjustment) => update({ adjustment })}
                                buttons={[{ value: "FIXED", label: "そのまま" }, { value: "PREVIOUS", label: "前倒し" }, { value: "NEXT", label: "後ろ倒し" }]} />
                        </>
                    )}
                    {(editor.useBusinessDay || editor.adjustment !== "FIXED") &&
                        <TextInput label="追加の休業日（任意・1行に1日）" placeholder="YYYY-MM-DD" multiline value={editor.holidays}
                            onChangeText={(holidays) => update({ holidays })} />}
                    {!!notice && <Text accessibilityRole="alert" accessibilityLiveRegion="assertive">{notice}</Text>}
                    <Button mode="contained" loading={busy} disabled={busy} onPress={() => { Keyboard.dismiss(); persist(editor, editor.active); }}>保存</Button>
                    {!editor.active && <Button disabled={busy} onPress={() => persist(editor, true)}>再開して保存</Button>}
                    <Button disabled={busy} onPress={() => setEditor(undefined)}>キャンセル</Button>
                </Card.Content></Card>
            ) : !generation ? (
                <Button mode="contained" icon="plus" disabled={busy} onPress={() => { setNotice(""); setGeneratedExpenseId(undefined); setEditor(newEditor()); }}>定期支出を追加</Button>
            ) : null}
            {rules.map((rule) => (
                <Card key={rule.ruleId} mode="outlined"><Card.Content style={styles.section}>
                    <Text variant="titleMedium">{rule.title}　{rule.amount.toLocaleString("ja-JP")}円</Text>
                    <Text>{nextLabel(rule, history?.ruleId === rule.ruleId ? history.items : undefined)}</Text>
                    <Button disabled={busy || !!generation} onPress={() => { setNotice(""); setGeneratedExpenseId(undefined); setEditor(edit(rule)); scroll.current?.scrollTo({ y: 0 }); }}>変更</Button>
                    {rule.active && <Button mode="contained-tonal" icon="receipt" disabled={busy || !!editor || !!generation}
                        onPress={() => openGeneration(rule)}>支出を生成</Button>}
                    {rule.active && <Button disabled={busy || !!editor || !!generation} onPress={() => Alert.alert("定期支出を停止", rule.title, [
                        { text: "キャンセル", style: "cancel" }, { text: "停止", onPress: () => persist(edit(rule), false) },
                    ])}>停止</Button>}
                    <Button disabled={busy || !!generation || !!editor} onPress={() => history?.ruleId === rule.ruleId
                        ? setHistory(undefined) : historyPage(rule.ruleId)}>発生済み明細</Button>
                    {history?.ruleId === rule.ruleId && (
                        <>
                            {!history.items.length && <Text>発生済み明細はありません。</Text>}
                            {history.items.map((item) => (
                                <Button key={item.expenseId} disabled={busy || !!generation || !!editor} onPress={() => navigation.navigate("ExpenseCreate", { expenseId: item.expenseId })}>
                                    {item.scheduledDate}の支出を開く
                                </Button>
                            ))}
                            {!!history.cursor && <Button disabled={busy || !!generation || !!editor} onPress={() => historyPage(rule.ruleId, history.cursor)}>以前の明細を表示</Button>}
                        </>
                    )}
                </Card.Content></Card>
            ))}
            {!!cursor && <Button disabled={busy || !!generation || !!editor} onPress={() => void run(async () => {
                const page = await listRecurringRules(groupId, cursor);
                setRules((old) => [...old, ...page.items.filter((item) => !old.some((rule) => rule.ruleId === item.ruleId))]);
                setCursor(page.cursor ?? undefined);
            })}>続きを表示</Button>}
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    content: { padding: 16, gap: 12 },
    section: { gap: 8 },
    loading: { margin: 16 },
});
