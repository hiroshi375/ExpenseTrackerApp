import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Card, Dialog, Icon, Portal, SegmentedButtons, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { transactionCsvColumns } from "../../amplify/data/transactionCsvColumns";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { loadCurrentHouseholdGroupSelection } from "../services/currentHouseholdGroupService";
import { shiftMonth } from "../services/groupMonthlyCashFlowService";
import {
    exportTransactionCsv, importTransactionCsv, previewTransactionCsv, type CsvKind, type CsvRow,
} from "../services/transactionCsvService";
import { isSelectableCsvRow, summarizeCsvSelection } from "../services/transactionCsvSelection";

const labels: Record<string, string> = {
    READY: "取込可能", INVALID: "入力エラー", ALREADY_IMPORTED: "登録済み",
    POSSIBLE_DUPLICATE: "重複候補", IMPORTED: "取込完了", RETRY: "要再試行",
};
const yen = (amount: number) => amount.toLocaleString("ja-JP") + "円";
type Preview = { csv: string; name: string; fingerprint: string; rows: CsvRow[] };

async function shareCsv(name: string, csv: string) {
    if (Platform.OS === "web" || !await Sharing.isAvailableAsync()) {
        throw new Error("この端末ではCSVファイルを共有できません。");
    }
    const folder = new Directory(Paths.cache, "transaction-csv-export");
    folder.create({ idempotent: true, intermediates: true });
    for (const previous of folder.list()) {
        if (previous instanceof File && previous.name.endsWith(".csv")) previous.delete();
    }
    const file = new File(folder, name);
    file.write(csv);
    await Sharing.shareAsync(file.uri, { mimeType: "text/csv", UTI: "public.comma-separated-values-text" });
}

export default function TransactionCsvScreen({
    route,
}: NativeStackScreenProps<RootStackParamList, "TransactionCsv">) {
    const { groupId } = route.params;
    const { bottom } = useSafeAreaInsets();
    const [groupName, setGroupName] = useState<string | null>();
    const [preview, setPreview] = useState<Preview>();
    const [selection, setSelection] = useState<number[]>([]);
    const [month, setMonth] = useState(() => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7));
    const [kind, setKind] = useState<CsvKind>("expense");
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const running = useRef(false);

    useFocusEffect(useCallback(() => {
        let active = true;
        setGroupName(undefined);
        loadCurrentHouseholdGroupSelection().then(({ groups, currentGroupId }) => {
            if (!active) return;
            const group = currentGroupId === groupId ? groups.find((item) => item.groupId === groupId) : undefined;
            setGroupName(group && (group.role === "OWNER" || group.role === "ADMIN") ? group.name : null);
        }).catch(() => { if (active) setGroupName(null); });
        return () => { active = false; };
    }, [groupId]));

    async function run(action: () => Promise<void>) {
        if (running.current || !groupName) return;
        running.current = true;
        setBusy(true);
        setNotice("");
        try {
            await action();
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "処理できませんでした。");
        } finally {
            running.current = false;
            setBusy(false);
        }
    }

    function choose() {
        void run(async () => {
            if (Platform.OS === "web") throw new Error("CSV取込はiPhoneまたはAndroidで操作してください。");
            const picked = await DocumentPicker.getDocumentAsync({ type: ["text/*", "application/vnd.ms-excel", "application/octet-stream"],
                copyToCacheDirectory: true, multiple: false });
            if (picked.canceled) return;
            const asset = picked.assets[0];
            const file = new File(asset.uri);
            let csv: string;
            try {
                if (!/\.csv$/i.test(asset.name)) throw new Error("拡張子が .csv のファイルを選択してください。");
                if ((asset.size ?? file.size) > 128 * 1024) throw new Error("CSVは128KB以下にしてください。");
                csv = await file.text();
            } finally {
                if (file.exists) file.delete();
            }
            const response = await previewTransactionCsv(groupId, csv);
            setPreview({ name: asset.name, csv, fingerprint: response.fingerprint, rows: response.rows });
            setSelection(response.rows.filter((row) => row.status === "READY").map((row) => row.row));
        });
    }

    const totals = summarizeCsvSelection(preview?.rows ?? [], selection);
    function save() {
        setConfirming(false);
        if (!preview || !totals.count) return;
        const selected = preview.rows.filter((row) => selection.includes(row.row) && isSelectableCsvRow(row)).map((row) => row.row);
        void run(async () => {
            let imported = 0;
            let alreadyImported = 0;
            let remaining = 0;
            let invalid = 0;
            for (let index = 0; index < selected.length; index += 25) {
                const rows = await importTransactionCsv(groupId, preview.csv, preview.fingerprint, selected.slice(index, index + 25));
                const results = new Map(rows.map((row) => [row.row, row]));
                imported += rows.filter((row) => row.status === "IMPORTED").length;
                alreadyImported += rows.filter((row) => row.status === "ALREADY_IMPORTED").length;
                remaining += rows.filter((row) => row.status === "RETRY").length;
                invalid += rows.filter((row) => row.status === "INVALID").length;
                setPreview((current) => current && { ...current,
                    rows: current.rows.map((row) => results.get(row.row) ?? row) });
                setSelection((current) => current.filter((row) => {
                    const result = results.get(row);
                    return !result || isSelectableCsvRow(result);
                }));
            }
            setNotice(`取込完了 ${imported}件 / 登録済み ${alreadyImported}件 / 要再試行 ${remaining}件 / 入力エラー ${invalid}件`);
        });
    }

    if (groupName === undefined) return <ActivityIndicator style={styles.loading} />;
    if (!groupName) return <Text style={styles.loading}>選択中のグループでCSV入出力を利用できるのはオーナーと管理者です。</Text>;

    return (
        <View style={styles.page}>
            <ScrollView style={styles.page} contentContainerStyle={[styles.content, !preview && { paddingBottom: 16 + bottom }]}>
                <Text variant="titleLarge">{groupName}</Text>
                <Card mode="outlined">
                    <Card.Content style={styles.section}>
                        <Text variant="titleMedium">CSVを出力</Text>
                        <View style={styles.month}>
                            <Button accessibilityLabel="前の月" disabled={busy} onPress={() => setMonth(shiftMonth(month, -1))}>前月</Button>
                            <Text variant="titleMedium">{month}</Text>
                            <Button accessibilityLabel="次の月" disabled={busy} onPress={() => setMonth(shiftMonth(month, 1))}>翌月</Button>
                        </View>
                        <SegmentedButtons value={kind} onValueChange={(value) => setKind(value as CsvKind)}
                            buttons={[{ value: "expense", label: "支出", disabled: busy }, { value: "income", label: "収入", disabled: busy }]} />
                        <Button mode="contained-tonal" icon="share-variant-outline" disabled={busy}
                            onPress={() => void run(async () => shareCsv(`${kind}-${month}.csv`, await exportTransactionCsv(groupId, kind, month)))}>
                            出力CSVを共有
                        </Button>
                    </Card.Content>
                </Card>
                <Card mode="outlined">
                    <Card.Content style={styles.section}>
                        <Text variant="titleMedium">CSVを取り込む</Text>
                        <Button mode="contained" icon="file-upload-outline" disabled={busy} onPress={choose}>CSVファイルを選択</Button>
                        <Button disabled={busy} onPress={() => void run(() =>
                            shareCsv("expense-tracker-template.csv", "\uFEFF" + transactionCsvColumns.join(",") + "\r\n"))}>
                            取込用テンプレートを共有
                        </Button>
                        {busy && <ActivityIndicator accessibilityLabel="CSV処理中" />}
                        {!!notice && <Text accessibilityLiveRegion="polite">{notice}</Text>}
                        {preview && (
                            <>
                                <Text variant="titleSmall">{preview.name} · {preview.rows.length}件</Text>
                                <Text>重複候補は内容を確認し、別取引として登録する場合だけ選択してください。</Text>
                                <View style={styles.table}>
                                    <View style={styles.tableLine}>
                                        <Text style={styles.rowNumber}>行</Text>
                                        <Text style={styles.details}>明細</Text>
                                        <Text style={styles.amount}>金額</Text>
                                    </View>
                                    {preview.rows.map((row) => {
                                        const selectable = isSelectableCsvRow(row);
                                        const checked = selection.includes(row.row);
                                        return (
                                            <View key={row.row} style={styles.tableRow}>
                                                <View style={styles.tableLine}>
                                                    <View style={styles.rowNumber}>
                                                        <Text>{row.row}</Text>
                                                        {selectable && (
                                                            <Pressable accessibilityRole="checkbox"
                                                                accessibilityLabel={`${row.row}件目を取込対象にする`}
                                                                accessibilityState={{ checked, disabled: busy }}
                                                                disabled={busy} hitSlop={4}
                                                                style={styles.checkbox}
                                                                onPress={() => setSelection((old) => old.includes(row.row)
                                                                    ? old.filter((id) => id !== row.row) : [...old, row.row])}>
                                                                <Icon source={checked ? "checkbox-marked" : "checkbox-blank-outline"} size={21} />
                                                            </Pressable>
                                                        )}
                                                    </View>
                                                    <View style={styles.details}>
                                                        <Text variant="titleSmall">{row.title || "件名なし"}</Text>
                                                        <Text variant="bodySmall">
                                                            {[row.date, row.kind === "income" ? "収入" : row.kind === "expense" ? "支出" : null,
                                                                labels[row.status] ?? row.status].filter(Boolean).join("  ")}
                                                        </Text>
                                                    </View>
                                                    <Text style={styles.amount}>{row.amount != null ? yen(row.amount) : "—"}</Text>
                                                </View>
                                                {!!row.message && <Text variant="bodySmall" style={styles.reason}>{row.message}</Text>}
                                            </View>
                                        );
                                    })}
                                </View>
                            </>
                        )}
                    </Card.Content>
                </Card>
            </ScrollView>
            {preview && (
                <View style={[styles.actions, { paddingBottom: 12 + bottom }]}>
                    <Text variant="titleSmall">{totals.count}件選択　支出 {yen(totals.expense)}　収入 {yen(totals.income)}</Text>
                    <Button mode="contained" disabled={!totals.count || busy} onPress={() => setConfirming(true)}>取込内容を確認</Button>
                </View>
            )}
            <Portal>
                <Dialog visible={confirming} onDismiss={() => setConfirming(false)}>
                    <Dialog.Title>取込内容の確認</Dialog.Title>
                    <Dialog.Content>
                        <Text>{groupName}に{totals.count}件を新規登録します。</Text>
                        <Text>支出合計 {yen(totals.expense)}　収入合計 {yen(totals.income)}</Text>
                        {!!totals.duplicates && <Text>重複候補{totals.duplicates}件を別取引として登録します。</Text>}
                    </Dialog.Content>
                    <Dialog.Actions>
                        <Button onPress={() => setConfirming(false)}>キャンセル</Button>
                        <Button onPress={save}>取り込む</Button>
                    </Dialog.Actions>
                </Dialog>
            </Portal>
        </View>
    );
}

const styles = StyleSheet.create({
    page: { flex: 1 },
    content: { padding: 16, gap: 16 },
    actions: { paddingHorizontal: 16, paddingTop: 8, gap: 8 },
    section: { gap: 10 },
    month: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    table: { gap: 4 },
    tableRow: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#A9A9A9", paddingVertical: 6 },
    tableLine: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
    rowNumber: { width: 38, alignItems: "center", textAlign: "center" },
    details: { flex: 1, minWidth: 0, gap: 2 },
    amount: { flexShrink: 1, maxWidth: "35%", textAlign: "right", fontVariant: ["tabular-nums"] },
    reason: { marginLeft: 44, marginTop: 4 },
    checkbox: { minWidth: 36, minHeight: 38, alignItems: "center", justifyContent: "center" },
    loading: { margin: 16 },
});
