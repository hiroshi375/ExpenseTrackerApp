import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { getCurrentUser } from "aws-amplify/auth";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Keyboard, ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, IconButton, RadioButton, Text, TextInput } from "react-native-paper";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { getCurrentHouseholdGroupId } from "../services/currentHouseholdGroupService";
import { normalizeExpenseFilterDateInput, parseExpenseFilterDate } from "../services/calendarDate";
import {
    createGroupIncome, IncomeEditConflict, incomeCategoryLabels, loadGroupIncome, updateGroupIncome, type GroupIncome,
} from "../services/groupIncomeService";
import { getCurrentDateInJapan } from "../services/homeFinances";

import CalendarDatePicker from "./CalendarDatePicker";

const categories = Object.keys(incomeCategoryLabels) as GroupIncome["category"][];

export default function IncomeFormScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, "IncomeCreate">) {
    const { groupId, groupName, userId, incomeId, returnToIncomeList } = route.params;
    const [requestId] = useState(randomUUID);
    const [calendarOpen, setCalendarOpen] = useState(false);
    const [title, setTitle] = useState("");
    const [amount, setAmount] = useState("");
    const [date, setDate] = useState(getCurrentDateInJapan);
    const [category, setCategory] = useState<GroupIncome["category"]>("UNCATEGORIZED");
    const [version, setVersion] = useState<number>();
    const [attempt, setAttempt] = useState(0);
    const [loadFailed, setLoadFailed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [conflict, setConflict] = useState(false);
    const [latest, setLatest] = useState<GroupIncome>();
    const pending = useRef(false);

    const requireCurrentSelection = useCallback(async () => {
        const activeGroupId = await getCurrentHouseholdGroupId();
        const activeUser = await getCurrentUser();
        if (activeUser.userId !== userId || activeGroupId !== groupId) {
            throw new Error("使用する家計簿が変わりました。ホームから開き直してください。");
        }
    }, [groupId, userId]);

    const apply = useCallback((item: GroupIncome) => {
        setTitle(item.title);
        setAmount(String(item.amount));
        setDate(item.receivedOn);
        setCategory(item.category);
        setVersion(item.version);
    }, []);

    useEffect(() => {
        if (incomeId === undefined) return;
        let active = true;
        setLoadFailed(false);
        setVersion(undefined);
        (async () => {
            await requireCurrentSelection();
            const item = await loadGroupIncome(groupId, incomeId);
            if (active && navigation.isFocused()) apply(item);
        })().catch(() => { if (active) setLoadFailed(true); });
        return () => { active = false; };
    }, [apply, attempt, groupId, incomeId, navigation, requireCurrentSelection]);

    async function submit() {
        if (pending.current || conflict || (incomeId !== undefined && version === undefined)) return;
        Keyboard.dismiss();
        const normalizedAmount = amount.normalize("NFKC").trim();
        const value = Number(normalizedAmount);
        const trimmed = title.trim();
        if (!trimmed || trimmed.length > 120 || !/^\d+$/.test(normalizedAmount) || !Number.isSafeInteger(value) || value <= 0) {
            Alert.alert("収入を確認", "件名（120文字以内）と、1円以上の金額を入力してください。");
            return;
        }
        pending.current = true;
        setSaving(true);
        try {
            const parsedDate = parseExpenseFilterDate(date);
            if (!parsedDate) throw new Error("入金日を入力してください。");
            await requireCurrentSelection();
            if (!navigation.isFocused()) return;
            const input = { groupId, title: trimmed, amount: value, receivedOn: parsedDate, category };
            const saved = incomeId === undefined
                ? await createGroupIncome({ ...input, incomeId: requestId })
                : await updateGroupIncome({ ...input, incomeId, expectedVersion: version! });
            if (!navigation.isFocused()) return;
            const month = saved.receivedOn.slice(0, 7);
            if (returnToIncomeList) {
                navigation.popTo("IncomeList", { groupId, groupName, userId, month, savedIncomeId: saved.incomeId });
            } else {
                navigation.popTo("Home", { month, savedIncome: { groupId, userId, incomeId: saved.incomeId } });
            }
        } catch (error) {
            if (!navigation.isFocused()) return;
            if (error instanceof IncomeEditConflict) {
                setConflict(true);
                setLatest(undefined);
            } else {
                Alert.alert("保存できませんでした", error instanceof Error ? error.message : "再試行してください。");
            }
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    async function loadLatest() {
        if (!incomeId || pending.current) return;
        pending.current = true;
        setSaving(true);
        try {
            await requireCurrentSelection();
            const item = await loadGroupIncome(groupId, incomeId);
            if (navigation.isFocused()) setLatest(item);
        } catch {
            if (navigation.isFocused()) Alert.alert("最新の収入を取得できませんでした", "時間をおいて再試行してください。");
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    if (incomeId !== undefined && version === undefined) {
        return (
            <ScrollView contentContainerStyle={styles.form}>
                {loadFailed ? <>
                    <Text accessibilityRole="alert">収入明細を取得できませんでした。</Text>
                    <Button onPress={() => setAttempt((value) => value + 1)}>再試行</Button>
                </> : <ActivityIndicator accessibilityLabel="収入明細を読み込み中" />}
                <Button onPress={() => navigation.goBack()}>戻る</Button>
            </ScrollView>
        );
    }

    return (
        <>
            <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag" contentContainerStyle={styles.form}>
                <Text variant="titleMedium">{groupName}</Text>
                <TextInput label="件名" mode="outlined" value={title} onChangeText={setTitle} disabled={saving} />
                <View style={styles.inputRow}>
                    <TextInput label="金額（円）" mode="outlined" value={amount} onChangeText={setAmount}
                        keyboardType="number-pad" disabled={saving} style={styles.numericInput} />
                    <IconButton icon="keyboard-close-outline" mode="contained-tonal" size={20}
                        accessibilityLabel="金額のキーボードを閉じる"
                        style={styles.keyboardAction} onPress={Keyboard.dismiss} />
                </View>
                <View style={styles.inputRow}>
                    <TextInput label="入金日" mode="outlined" value={date} onChangeText={setDate}
                        onBlur={() => setDate(normalizeExpenseFilterDateInput)}
                        keyboardType="number-pad" disabled={saving} style={styles.numericInput}
                        right={<TextInput.Icon icon="calendar" accessibilityLabel="入金日のカレンダー"
                            disabled={saving} forceTextInputFocus={false} onPress={() => {
                                Keyboard.dismiss();
                                setCalendarOpen(true);
                            }} />} />
                    <IconButton icon="keyboard-close-outline" mode="contained-tonal" size={20}
                        accessibilityLabel="入金日のキーボードを閉じる"
                        style={styles.keyboardAction} onPress={Keyboard.dismiss} />
                </View>
                <Text variant="titleSmall">カテゴリ</Text>
                <RadioButton.Group value={category} onValueChange={(value) => setCategory(value as GroupIncome["category"])}>
                    {categories.map((item) => <RadioButton.Item key={item} label={incomeCategoryLabels[item]} value={item} disabled={saving} />)}
                </RadioButton.Group>
                {conflict && <>
                    <Text accessibilityRole="alert">この収入は別の操作で更新されました。入力内容は保持しています。最新の内容を確認してください。</Text>
                    <Button disabled={saving} onPress={() => void loadLatest()}>最新の内容を取得</Button>
                    {latest && <>
                        <Text>最新の内容　{latest.title}・{latest.amount.toLocaleString("ja-JP")}円・{latest.receivedOn}・{incomeCategoryLabels[latest.category]}</Text>
                        <Button disabled={saving} onPress={() => { apply(latest); setConflict(false); }}>最新の内容をフォームに反映</Button>
                        <Button disabled={saving} onPress={() => { setVersion(latest.version); setConflict(false); }}>入力内容を維持して編集を続ける</Button>
                    </>}
                </>}
                <Button mode="contained" loading={saving} disabled={saving || conflict} onPress={() => void submit()}>
                    {incomeId === undefined ? "収入を保存" : "変更を保存"}
                </Button>
                <Button disabled={saving} onPress={() => navigation.goBack()}>キャンセル</Button>
            </ScrollView>
            {calendarOpen && <CalendarDatePicker label="入金日を選択" value={date}
                onSelect={setDate} onDismiss={() => setCalendarOpen(false)} />}
        </>
    );
}

const styles = StyleSheet.create({
    form: { padding: 16, paddingBottom: 32, gap: 10 },
    inputRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    numericInput: { flex: 1 },
    keyboardAction: { width: 44, height: 44, margin: 0 },
});
