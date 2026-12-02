import "../config/amplifyInit";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { generateClient } from "aws-amplify/data";
import { useCallback, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { Button, Card, Text } from "react-native-paper";
import { canReviewGroupExpenses } from "../../amplify/data/expenseReviewRoles";
import type { Schema } from "../../amplify/data/resource";
import type { RootStackParamList } from "../navigation/RootNavigator";

import { listSelectedGroupExpenses } from "../services/groupExpenseListService";

const client = generateClient<Schema>();

type Props = NativeStackScreenProps<RootStackParamList, "ApprovalList">;

export default function ApprovalList({ navigation }: Props) {
  const [items, setItems] = useState<Schema["GroupExpenseListItem"]["type"][]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const requestId = useRef(0);

  const fetchPendingExpenses = useCallback(async () => {
    const request = ++requestId.current;
    setItems([]);
    setRefreshing(true);
    try {
      const { group, items: expenses } = await listSelectedGroupExpenses();
      if (request === requestId.current && group && canReviewGroupExpenses(group.role)) {
        setItems(expenses.filter(
          (item) => item.hasPendingApprovalRequest ||
            (!item.hasApprovalRequestHistory && (!item.approvalStatus || item.approvalStatus === "pending")),
        ));
      }
    } catch (error) {
      console.error(error);
      if (request === requestId.current) {
        Alert.alert("エラー", "承認対象の取得に失敗しました");
      }
    } finally {
      if (request === requestId.current) {
        setRefreshing(false);
      }
    }
  }, []);

  const reviewExpense = async (id: string, decision: "approved" | "rejected") => {
    try {
      const { data, errors } = await client.mutations.reviewGroupExpense(
        { id, decision },
        { authMode: "userPool" },
      );
      if (errors?.length || data !== id) {
        throw new Error("支出の承認状態を変更できませんでした。");
      }

      Alert.alert("完了", decision === "approved" ? "承認しました" : "却下しました");
    } catch (error) {
      console.error("[ApprovalList] review error:", error);
      Alert.alert("エラー", "支出の承認状態を変更できませんでした。");
    }
    await fetchPendingExpenses();
  };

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
        setItems([]);
      };
    }, [fetchPendingExpenses]),
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={fetchPendingExpenses} />
        }
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 80,
        }}
        ListEmptyComponent={
          <Text style={{ textAlign: "center", marginTop: 40 }}>
            承認待ちの経費はありません
          </Text>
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

              {item.hasPendingApprovalRequest ? (
                <Text style={{ marginTop: 12 }}>承認待ちの申請があります。</Text>
              ) : (
                <View style={styles.buttonRow}>
                  <Button
                    mode="contained"
                    onPress={() => reviewExpense(item.id, "approved")}
                    buttonColor="#4f6f5f"
                    textColor="#ffffff"
                    style={styles.button}
                  >
                    承認
                  </Button>

                  <Button
                    mode="contained"
                    onPress={() => reviewExpense(item.id, "rejected")}
                    buttonColor="#6f5f5f"
                    textColor="#ffffff"
                    style={styles.button}
                  >
                    却下
                  </Button>
                </View>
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
                {item.hasPendingApprovalRequest ? "申請内容・履歴を確認" : "詳細を確認"}
              </Button>
            </Card.Content>
          </Card>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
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
  buttonRow: {
    flexDirection: "row",
    gap: 12,
    marginTop: 18,
  },
  button: {
    flex: 1,
  },
});
