import "../config/amplifyInit";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useRef, useState } from "react";
import {
  FlatList,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { ActivityIndicator, Button, Card, Text } from "react-native-paper";
import type { RootStackParamList } from "../navigation/RootNavigator";

import { loadSelectedGroupPendingApprovals, type PendingApprovalList } from "../services/groupPendingApprovalService";

import { formatExpenseApprovalState } from "./expenseApprovalLabels";

type Props = NativeStackScreenProps<RootStackParamList, "ApprovalList">;

export default function ApprovalList({ navigation }: Props) {
  const [result, setResult] = useState<PendingApprovalList | null>();
  const requestId = useRef(0);

  const fetchPendingExpenses = useCallback(async () => {
    const request = ++requestId.current;
    setResult(undefined);
    try {
      const page = await loadSelectedGroupPendingApprovals();
      if (request === requestId.current) setResult(page);
    } catch {
      if (request === requestId.current) setResult(null);
    }
  }, []);

  const formatAmount = (amount: number) => {
    return new Intl.NumberFormat("ja-JP", {
      style: "currency",
      currency: "JPY",
    }).format(amount);
  };

  const formatDate = (value: string) => {
    const d = new Date(value);

    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");

    return `${yyyy}-${mm}-${dd}`;
  };

  useFocusEffect(
    useCallback(() => {
      void fetchPendingExpenses();
      return () => {
        requestId.current += 1;
        setResult(undefined);
      };
    }, [fetchPendingExpenses]),
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={result?.status === "ready" ? result.items : []}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl refreshing={result === undefined} onRefresh={fetchPendingExpenses} />
        }
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 80,
        }}
        ListHeaderComponent={result?.status === "ready" ? (
          <View style={styles.header}>
            <Text variant="titleMedium">{result.groupName}</Text>
            {result.readOnly && <Text>現在は閲覧のみ可能です。申請と判定は一時停止中です。</Text>}
          </View>
        ) : null}
        ListEmptyComponent={
          <View style={styles.empty}>
            {result === undefined ? <ActivityIndicator accessibilityLabel="承認待ちを読み込み中" /> :
              result === null ? (
                <>
                  <Text>承認待ちの経費を取得できませんでした。</Text>
                  <Button onPress={() => void fetchPendingExpenses()}>再試行</Button>
                </>
              ) : result.status === "forbidden" ? <Text>このグループの承認待ち一覧を閲覧する権限がありません。</Text> :
                result.status === "no-group" ? <Text>家計簿グループを選択してください。</Text> :
                  <Text>承認待ちの経費はありません</Text>}
          </View>
        }
        renderItem={({ item }) => (
          <Card mode="elevated" style={styles.card}>
            <Card.Content>
              <Text variant="titleMedium" style={styles.title}>
                {item.title}
              </Text>

              <View style={styles.row}>
                <Text style={styles.label}>金額</Text>
                <Text style={styles.value}>{formatAmount(item.amount)}</Text>
              </View>

              <View style={styles.row}>
                <Text style={styles.label}>店舗名</Text>
                <Text style={styles.value}>{item.storeName ?? ""}</Text>
              </View>

              <View style={styles.row}>
                <Text style={styles.label}>支払方法</Text>
                <Text style={styles.value}>{item.paymentMethod}</Text>
              </View>

              <View style={styles.row}>
                <Text style={styles.label}>利用日</Text>
                <Text style={styles.value}>
                  {formatDate(item.transactionDate)}
                </Text>
              </View>

              <View style={styles.memoArea}>
                <Text style={styles.label}>メモ</Text>
                <Text>{item.description ?? ""}</Text>
              </View>

              <Text style={{ marginTop: 12 }}>{formatExpenseApprovalState(item.approvalState)}</Text>
              {item.approvalState === "LEGACY_PENDING" && (
                <Text>{result?.status === "ready" && result.readOnly
                  ? "旧方式の承認待ちです。通常モードに戻ると、作成者が新方式で申請できます。"
                  : "作成者が支出詳細から新方式で申請すると、承認・却下できます。"}</Text>
              )}

              <Button
                mode="outlined"
                onPress={() =>
                  navigation.navigate("ExpenseCreate", {
                    expenseId: item.id,
                  })
                }
                style={{ marginTop: 12 }}
              >
                {item.approvalState === "PENDING" ? "申請内容・履歴を確認" : "詳細を確認"}
              </Button>
            </Card.Content>
          </Card>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { gap: 6, marginBottom: 12 },
  empty: { alignItems: "center", marginTop: 24, gap: 8 },
  card: {
    marginBottom: 12,
  },
  title: {
    marginBottom: 12,
    fontWeight: "bold",
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 6,
  },
  label: {
    color: "gray",
    fontSize: 13,
  },
  value: {
    fontSize: 13,
    textAlign: "right",
  },
  memoArea: {
    marginTop: 10,
  },
});
