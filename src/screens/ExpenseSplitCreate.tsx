import "../config/amplifyInit";
import { CommonActions } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { generateClient } from "aws-amplify/data";
import { useEffect, useRef, useState } from "react";
import { Alert, ScrollView } from "react-native";
import { Button, Card, Text, TextInput } from "react-native-paper";
import type { Schema } from "../../amplify/data/resource";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { getCurrentHouseholdGroupId } from "../services/currentHouseholdGroupService";

import { registerExpenseWithDuplicateCheck, type ExpenseRegistrationAttempt } from "../services/expenseRegistrationService";
import { useGroupCategories } from "../services/useGroupCategories";
import CategoryPicker from "./CategoryPicker";
import ReceiptImageViewer from "./ReceiptImageViewer";

type Props = NativeStackScreenProps<RootStackParamList, "ExpenseSplitCreate">;

const client = generateClient<Schema>();
const MAX_WRITE_OPERATIONS = 100;
// One operation for each of the group, membership, and requestId checks.
const FIXED_WRITE_OPERATIONS = 3;
const yen = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 6 });
type DraftRow = {
  key: number;
  title: string;
  amount: string;
  description: string;
  categoryId: string;
  categoryHint?: string;
};

function confirmDifference(difference: number) {
  return new Promise<boolean>((resolve) => {
    Alert.alert("レシート合計と差額があります",
      `明細合計はレシート合計より${yen.format(Math.abs(difference))}円${difference > 0 ? "不足" : "超過"}しています。このまま登録しますか？`, [
        { text: "明細を修正", style: "cancel", onPress: () => resolve(false) },
        { text: "このまま登録", onPress: () => resolve(true) },
      ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

function blankRow(key: number): DraftRow {
  return { key, title: "", amount: "", description: "", categoryId: "default" };
}

export default function ExpenseSplitCreate({ route, navigation }: Props) {
  const { receiptImagePath, receiptPreviewUri, receiptTotal, storeName, paymentMethod, transactionDate, items } =
    route.params;
  const [draftDate] = useState(() => transactionDate ?? new Date().toISOString());

  const [rows, setRows] = useState<DraftRow[]>(() => items.length ? items.map((item, index) => ({
    key: index, title: item.title, amount: item.amount ? String(item.amount) : "",
    description: item.description ?? "", categoryHint: item.categoryId, categoryId: "default",
  })) : [blankRow(0)]);
  const nextRowKey = useRef(Math.max(1, items.length));
  const amounts = rows.map((row) => Number(row.amount.trim().replace(/,/g, "")));
  const hasUnfilledAmount = !rows.length || amounts.some((value) => !Number.isFinite(value) || value === 0);
  const lineTotal = amounts.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0);
  const difference = receiptTotal === undefined ? undefined : receiptTotal - lineTotal;
  const categoryCount = new Set(rows.map((row) => row.categoryId.trim())
    .filter((id) => id && id !== "default")).size;
  const maxRowsAndCategories = MAX_WRITE_OPERATIONS - FIXED_WRITE_OPERATIONS - Number(Boolean(receiptImagePath?.trim()));
  const exceedsLimit = rows.length + categoryCount > maxRowsAndCategories;
  const [groupId, setGroupId] = useState(route.params.groupId ?? null);
  const categories = useGroupCategories(groupId);
  useEffect(() => {
    if (route.params.groupId) return;
    let active = true;
    getCurrentHouseholdGroupId().then(
      (id) => { if (active) setGroupId(id); },
      () => { if (active) setGroupId(null); },
    );
    return () => { active = false; };
  }, [route.params.groupId]);
  const [loading, setLoading] = useState(false);
  const saving = useRef(false);
  const registration = useRef<ExpenseRegistrationAttempt | null>(null);

  const updateRow = (key: number, field: "title" | "amount" | "description" | "categoryId", value: string) => {
    setRows((prev) => prev.map((row) => row.key === key ? { ...row, [field]: value } : row));
  };

  const addRow = () => {
    const row = blankRow(nextRowKey.current++);
    setRows((prev) => prev.length + categoryCount < maxRowsAndCategories ? [...prev, row] : prev);
  };

  const removeRow = (key: number) => setRows((prev) => prev.filter((row) => row.key !== key));
  const selectedPaymentMethod = paymentMethod?.trim() || "現金";
  const onSaveAll = async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      if (!rows.length) {
        Alert.alert("エラー", "登録対象の明細がありません");
        return;
      }

      if (hasUnfilledAmount || rows.some((row) => !row.title.trim())) {
        Alert.alert("エラー", "件名または金額が空欄、0円、または無効な明細があります");
        return;
      }

      if (exceedsLimit) {
        Alert.alert("一括登録の上限", `明細数と使用するカテゴリの種類数の合計を${maxRowsAndCategories}以下にしてください。`);
        return;
      }

      if (!groupId) {
        Alert.alert("家計簿グループ", "家計簿グループ管理で使用するグループを選択してください。");
        return;
      }

      setLoading(true);
      if (difference !== undefined && yen.format(Math.abs(difference)) !== "0" && !await confirmDifference(difference)) return;

      const input = {
        groupId,
        items: rows.map((row, index) => ({
          title: row.title,
          amount: amounts[index],
          selectedCategoryId: row.categoryId,
          description: row.description,
        })),
        paymentMethod: selectedPaymentMethod,
        transactionDate: draftDate,
        storeName,
        receiptImage: receiptImagePath || undefined,
      };
      const total = receiptTotal ?? lineTotal;
      const data = await registerExpenseWithDuplicateCheck(
        registration, input, total,
        (id) => navigation.push("ExpenseCreate", { expenseId: id }),
        (requestId) => client.mutations.createGroupExpenseSplit({ ...input, requestId }, { authMode: "userPool" }),
      );
      if (!data) return;
      if (data.length !== rows.length) throw new Error("一括登録の結果を確認できませんでした。");
      navigation.dispatch((state) => {
        const routes = state.routes.slice(0, state.index + 1);
        const names = routes.map(({ name }) => name);
        const listIndex = names.lastIndexOf("ExpenseList");
        const draftIndex = names.lastIndexOf("ExpenseCreate");
        const next = listIndex >= 0
          ? routes.slice(0, listIndex + 1)
          : [...routes.slice(0, draftIndex >= 0 ? draftIndex : state.index), { name: "ExpenseList" }];
        return { ...CommonActions.reset({ ...state, routes: next, index: next.length - 1 }), target: state.key };
      });
      Alert.alert("成功", `${data.length}件登録しました`);
    } catch (e) {
      console.error(e);
      Alert.alert("エラー", "一括登録の結果を確認できませんでした。同じ内容で再試行してください。");
    } finally {
      saving.current = false;
      setLoading(false);
    }
  };

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 80 }}>
      <Text style={{ marginBottom: 12 }}>
        {items.length ? "読み取った明細を確認し、必要に応じて修正してください。"
          : "明細を読み取れませんでした。レシートを見ながら手入力できます。"}
      </Text>

      {receiptPreviewUri && <ReceiptImageViewer uri={receiptPreviewUri} />}
      <Card mode="outlined" style={{ marginVertical: 12 }}>
        <Card.Content>
          <Text variant="titleSmall">合計の確認</Text>
          <Text>レシート合計（OCR）: {receiptTotal === undefined ? "読み取りなし" : yen.format(receiptTotal) + "円"}</Text>
          <Text>明細合計{hasUnfilledAmount ? "（入力途中）" : ""}: {yen.format(lineTotal)}円</Text>
          {difference !== undefined && (
            <Text accessibilityLiveRegion="polite">
              {yen.format(Math.abs(difference)) === "0" ? "差額：0円"
                : `差額：${yen.format(Math.abs(difference))}円（明細が${difference > 0 ? "不足" : "超過"}）`}
            </Text>
          )}
        </Card.Content>
      </Card>

      {categories.failed && <Button onPress={categories.reload}>カテゴリを再取得</Button>}

      {rows.map((row, index) => (
        <Card key={row.key} style={{ marginBottom: 12 }}>
          <Card.Content>
            <Text>明細 {index + 1}</Text>

            <TextInput
              label="件名"
              value={row.title}
              onChangeText={(text) => updateRow(row.key, "title", text)}
              editable={!loading}
              mode="outlined"
              style={{ marginTop: 8 }}
            />

            <TextInput
              label="金額"
              value={row.amount}
              onChangeText={(text) => updateRow(row.key, "amount", text)}
              keyboardType="numbers-and-punctuation"
              editable={!loading}
              mode="outlined"
              style={{ marginTop: 8 }}
            />

            <TextInput
              label="メモ"
              value={row.description ?? ""}
              onChangeText={(text) => updateRow(row.key, "description", text)}
              editable={!loading}
              mode="outlined"
              style={{ marginTop: 8 }}
            />

            <CategoryPicker items={categories.items} value={row.categoryId}
              categoryHint={row.categoryHint} onChange={loading ? undefined : (id) => updateRow(row.key, "categoryId", id)} />

            <Button
              mode="outlined"
              disabled={loading}
              onPress={() => removeRow(row.key)}
              style={{ marginTop: 8 }}
            >
              この明細を削除
            </Button>
          </Card.Content>
        </Card>
      ))}

      <Text variant="bodySmall" accessibilityLiveRegion="polite">
        明細 {rows.length}件 ＋ カテゴリ {categoryCount}種類 ／ 上限 {maxRowsAndCategories}（未分類を除く）
      </Text>
      {exceedsLimit && <Text>上限を超えています。明細を減らすか、使用するカテゴリの種類を減らしてください。</Text>}
      <Button mode="outlined" onPress={addRow}
        disabled={loading || rows.length + categoryCount >= maxRowsAndCategories}>明細を追加</Button>

      <Button
        mode="contained"
        onPress={onSaveAll}
        disabled={loading || !rows.length}
        style={{ marginTop: 12 }}
      >
        {loading ? "登録中..." : "まとめて登録"}
      </Button>
    </ScrollView>
  );
}
