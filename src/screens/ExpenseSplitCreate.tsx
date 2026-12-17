import "../config/amplifyInit";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { generateClient } from "aws-amplify/data";
import { useEffect, useRef, useState } from "react";
import { Alert, ScrollView } from "react-native";
import { Button, Card, Text, TextInput } from "react-native-paper";
import type { Schema } from "../../amplify/data/resource";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { getCurrentHouseholdGroupId } from "../services/currentHouseholdGroupService";

import { useGroupCategories } from "../services/useGroupCategories";
import CategoryPicker from "./CategoryPicker";

type Props = NativeStackScreenProps<RootStackParamList, "ExpenseSplitCreate">;

const client = generateClient<Schema>();

export default function ExpenseSplitCreate({ route, navigation }: Props) {
  const { receiptImagePath, storeName, paymentMethod, transactionDate, items } =
    route.params;

  const [rows, setRows] = useState(() => items.map(({ categoryId, ...item }, index) => ({
    ...item, key: index, categoryHint: categoryId, categoryId: "default",
  })));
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

  const updateRow = (index: number, key: string, value: string) => {
    setRows((prev) =>
      prev.map((row, i) =>
        i === index
          ? {
              ...row,
              [key]: key === "amount" ? Number(value) : value,
            }
          : row,
      ),
    );
  };

  const removeRow = (index: number) => {
    setRows((prev) => prev.filter((_, i) => i !== index));
  };
  const selectedPaymentMethod = paymentMethod?.trim() || "現金";
  const onSaveAll = async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      if (!rows.length) {
        Alert.alert("エラー", "登録対象の明細がありません");
        return;
      }

      const invalid = rows.some(
        (row) => !row.title?.trim() || !row.amount || !Number.isFinite(row.amount),
      );

      if (invalid) {
        Alert.alert("エラー", "件名または金額が未入力の明細があります");
        return;
      }

      setLoading(true);

      if (!groupId) {
        Alert.alert("家計簿グループ", "家計簿グループ管理で使用するグループを選択してください。");
        return;
      }

      const { data, errors } = await client.mutations.createGroupExpenseSplit(
        {
          groupId,
          items: rows.map((row) => ({
            title: row.title,
            amount: row.amount,
            selectedCategoryId: row.categoryId,
            description: row.description,
          })),
          paymentMethod: selectedPaymentMethod,
          transactionDate: transactionDate ?? new Date().toISOString(),
          storeName,
          receiptImage: receiptImagePath,
        },
        { authMode: "userPool" },
      );
      if (errors?.length || data?.length !== rows.length) {
        throw new Error(errors?.[0]?.message ?? "一括登録の結果を確認できませんでした。");
      }
      Alert.alert("成功", `${data.length}件登録しました`);
      navigation.navigate("ExpenseList");
    } catch (e) {
      console.error(e);
      Alert.alert("エラー", e instanceof Error ? e.message : "一括登録に失敗しました");
    } finally {
      saving.current = false;
      setLoading(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 80 }}>
      <Text style={{ marginBottom: 12 }}>
        レシート明細を確認し、必要に応じて修正してください。
      </Text>

      {categories.failed && <Button onPress={categories.reload}>カテゴリを再取得</Button>}

      {rows.map((row, index) => (
        <Card key={row.key} style={{ marginBottom: 12 }}>
          <Card.Content>
            <Text>明細 {index + 1}</Text>

            <TextInput
              label="件名"
              value={row.title}
              onChangeText={(text) => updateRow(index, "title", text)}
              mode="outlined"
              style={{ marginTop: 8 }}
            />

            <TextInput
              label="金額"
              value={String(row.amount ?? "")}
              onChangeText={(text) => updateRow(index, "amount", text)}
              keyboardType="numeric"
              mode="outlined"
              style={{ marginTop: 8 }}
            />

            <TextInput
              label="メモ"
              value={row.description ?? ""}
              onChangeText={(text) => updateRow(index, "description", text)}
              mode="outlined"
              style={{ marginTop: 8 }}
            />

            <CategoryPicker items={categories.items} value={row.categoryId}
              categoryHint={row.categoryHint} onChange={(id) => updateRow(index, "categoryId", id)} />

            <Button
              mode="outlined"
              onPress={() => removeRow(index)}
              style={{ marginTop: 8 }}
            >
              この明細を削除
            </Button>
          </Card.Content>
        </Card>
      ))}

      <Button
        mode="contained"
        onPress={onSaveAll}
        disabled={loading}
        style={{ marginTop: 12 }}
      >
        {loading ? "登録中..." : "まとめて登録"}
      </Button>
    </ScrollView>
  );
}
