import "../config/amplifyInit";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { getCurrentUser, signOut } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { useCallback, useRef, useState } from "react";
import {
    Alert,
    FlatList,
    RefreshControl,
    StyleSheet,
    View,
} from "react-native";
import { Button, Card, FAB, Surface, Text } from "react-native-paper";
import { canReviewGroupExpenses } from "../../amplify/data/expenseReviewRoles";
import type { Schema } from "../../amplify/data/resource";
import type { RootStackParamList } from "../navigation/RootNavigator";

import { formatCategoryLabel, type GroupCategoryItem } from "../services/categoryLabels";
import { listGroupCategories } from "../services/groupCategoryService";
import { listSelectedGroupExpenses } from "../services/groupExpenseListService";

import { formatExpenseApprovalState } from "./expenseApprovalLabels";

const client = generateClient<Schema>();

const NAVIGATION_STATE_KEY = "expense-tracker-navigation-state-v1";

const handleSignOut = async () => {
    try {
        // 保存済みのNavigation状態を削除
        // これをしないと、次回ログイン時に前回のExpenseCreateなどへ復元される可能性がある
        await AsyncStorage.removeItem(NAVIGATION_STATE_KEY);
        await signOut();
    } catch (e) {
        console.error(e);
        Alert.alert("エラー", "サインアウトに失敗しました");
    }
};

// 長すぎるテキストは省略するユーティリティ関数
const truncateText = (text: string | null | undefined, maxLength: number) => {
    if (!text) return "";
    return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
};

type Props = NativeStackScreenProps<RootStackParamList, "ExpenseList">;

export default function ExpenseList({ navigation }: Props) {
    type ExpenseRow = Schema["GroupExpenseListItem"]["type"] & { userName: string };
    const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
    const [refreshing, setRefreshing] = useState(false);
    const [categoryItems, setCategoryItems] = useState<GroupCategoryItem[] | null>(null);
    const [groupId, setGroupId] = useState<string | null>(null);
    const [groupName, setGroupName] = useState<string | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [canApprove, setCanApprove] = useState(false);
    const requestId = useRef(0);

    const fetchExpenses = useCallback(async () => {
        const request = ++requestId.current;
        setExpenses([]);
        setGroupName(null);
        setGroupId(null);
        setCategoryItems(null);
        setCanApprove(false);
        setLoadFailed(false);
        setRefreshing(true);

        try {
            const { userId } = await getCurrentUser();
            const { group, items } = await listSelectedGroupExpenses();
            const categoryRequest = group ? listGroupCategories(group.groupId).catch(() => null) : null;
            const users = items.length
                ? await client.models.User.list({ authMode: "userPool" })
                : null;
            const userNames = new Map(users?.data.map((user) => [user.userId, user.username]));
            const categoryResult = await categoryRequest;
            const currentUser = await getCurrentUser();
            if (request === requestId.current && userId === currentUser.userId) {
                setGroupName(group?.name ?? null);
                setGroupId(group?.groupId ?? null);
                setCategoryItems(categoryResult?.items ?? null);
                setCanApprove(group !== null && canReviewGroupExpenses(group.role));
                setExpenses(items.map((item) => ({
                    ...item,
                    userName: userNames.get(item.userId) ?? "不明",
                })));
            }
        } catch (error) {
            console.error("[ExpenseList] load error:", error);
            if (request === requestId.current) {
                setLoadFailed(true);
            }
        } finally {
            if (request === requestId.current) {
                setRefreshing(false);
            }
        }
    }, []);

    // -----------------------------
    // 金額フォーマット
    // -----------------------------
    const formatAmount = (amount: number) => {
        return new Intl.NumberFormat("ja-JP", {
            style: "currency",
            currency: "JPY",
        }).format(amount);
    };

    // -----------------------------
    // 日付フォーマット
    // -----------------------------
    const formatDate = (value: string) => {
        const d = new Date(value);

        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, "0");
        const dd = String(d.getDate()).padStart(2, "0");
        const hh = String(d.getHours()).padStart(2, "0");
        const min = String(d.getMinutes()).padStart(2, "0");

        return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
    };

    // -----------------------------
    // フォーカス時にデータ再取得
    // -----------------------------
    useFocusEffect(
        useCallback(() => {
            void fetchExpenses();
            return () => {
                requestId.current += 1;
                setExpenses([]);
                setGroupName(null);
        setGroupId(null);
        setCategoryItems(null);
                setCanApprove(false);
            };
        }, [fetchExpenses]),
    );

    // -----------------------------
    // スタイル
    // -----------------------------
    const styles = StyleSheet.create({
        row: {
            flexDirection: "row",
            justifyContent: "space-between",
            marginTop: 2, // ←高さ圧縮のポイント
        },
        left: {
            fontSize: 13,
        },
        right: {
            fontSize: 13,
            textAlign: "right",
        },
        center: {
            fontSize: 13,
            textAlign: "center",
        },
        status: {
            fontSize: 12,
            color: "gray",
        },
        ocr: {
            flex: 1,
            fontSize: 12,
            textAlign: "center",
            color: "blue",
        },
    });

    return (
        <View style={{ flex: 1 }}>
            {groupName !== null && (
                <View style={{ marginHorizontal: 10 }}>
                    <Text variant="titleMedium">{groupName}</Text>
                    {groupId && (
                        <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                            <Button compact icon="chart-box-outline"
                                onPress={() => navigation.navigate("MonthlyExpenseDashboard", { groupId, groupName })}>
                                月間ダッシュボード
                            </Button>
                            <Button compact icon="tag-outline"
                                onPress={() => navigation.navigate("GroupCategoryManagement", { groupId, groupName })}>
                                カテゴリ
                            </Button>
                        </View>
                    )}
                </View>
            )}
            <FlatList
                ListEmptyComponent={refreshing ? null : (
                    <View style={{ margin: 10 }}>
                        <Text>{loadFailed
                            ? "支出一覧を取得できませんでした。"
                            : groupName === null
                                ? "家計簿グループ管理で使用するグループを選択してください。"
                                : "このグループに支出はありません。"}</Text>
                        {loadFailed && <Button onPress={fetchExpenses}>再試行</Button>}
                    </View>
                )}
                style={{ flex: 1 }}
                data={expenses}
                keyExtractor={(item) => item.id}
                refreshControl={
                    <RefreshControl
                        refreshing={refreshing}
                        onRefresh={fetchExpenses}
                    />
                }
                renderItem={({ item }) => (
                    <Card
                        mode="elevated"
                        onPress={() => {
                            navigation.navigate("ExpenseCreate", {
                                expenseId: item.id,
                            });
                        }}
                        style={{
                            margin: 10,
                            marginBottom: 2,
                        }}
                    >
                        <Card.Content
                            style={{
                                paddingVertical: 6,
                                paddingHorizontal: 10,
                            }}
                        >
                            {/* 1行目 */}
                            <View style={styles.row}>
                                <Text style={styles.left}>
                                    {truncateText(item.title, 18)}
                                </Text>
                                <Text style={styles.right}>
                                    {truncateText(item.storeName, 13)}
                                </Text>
                            </View>

                            <Text variant="bodySmall">
                                {categoryItems || !item.categoryId || item.categoryId === "default"
                                    ? formatCategoryLabel(item.categoryId, categoryItems ?? [])
                                    : "カテゴリ取得不可"}
                            </Text>

                            {/* 2行目 */}
                            <View style={styles.row}>
                                <Text style={styles.left}>
                                    {formatAmount(item.amount)}
                                </Text>
                                <Text style={styles.right}>
                                    {formatDate(item.transactionDate)}
                                </Text>
                            </View>

                            {/* 3行目 */}
                            <View style={styles.row}>
                                <View style={{ flex: 1 }}>
                                    <Text style={styles.left}>
                                        {item.paymentMethod}
                                    </Text>
                                </View>

                                <View style={{ flex: 1 }}>
                                    <Text style={styles.center}>
                                        {item.userName}
                                    </Text>
                                </View>

                                <View style={{ flex: 1 }}>
                                    <Text
                                        style={{
                                            fontSize: 12,
                                            color: "blue",
                                            textAlign: "center",
                                        }}
                                    >
                                        {item.receiptImage ? "OCR" : ""}
                                    </Text>
                                </View>

                                <View style={{ flex: 1 }}>
                                    <Text
                                        style={{
                                            fontSize: 12,
                                            textAlign: "right",
                                            color:
                                                item.approvalState === "APPROVED" || item.approvalState === "LEGACY_APPROVED"
                                                    ? "green"
                                                    : item.approvalState === "REJECTED" || item.approvalState === "LEGACY_REJECTED"
                                                      ? "red"
                                                      : "gray",
                                        }}
                                    >
                                        {formatExpenseApprovalState(
                                            item.approvalState,
                                        )}
                                    </Text>
                                </View>
                            </View>
                        </Card.Content>
                    </Card>
                )}
            />

            {/* 家計簿グループ作成ボタン */}
            <Surface
                elevation={4}
                style={{
                    alignSelf: "center",
                    width: "90%",
                    marginTop: 6,
                    marginBottom: 6,
                    borderRadius: 12,
                    overflow: "hidden",
                }}
            >
                <Button
                    mode="outlined"
                    onPress={() =>
                        navigation.navigate("HouseholdGroupManagement")
                    }
                    textColor="#4f5f6f"
                    contentStyle={{
                        paddingVertical: 8,
                    }}
                    labelStyle={{
                        fontSize: 16,
                        fontWeight: "bold",
                    }}
                    style={{
                        borderRadius: 12,
                    }}
                >
                    家計簿グループ管理
                </Button>
            </Surface>

            {/* 承認画面へボタン */}
            {canApprove && (
                <Surface
                    elevation={4}
                    style={{
                        alignSelf: "center",
                        width: "90%",
                        marginTop: 6,
                        marginBottom: 12,
                        borderRadius: 12,
                        overflow: "hidden",
                    }}
                >
                    <Button
                        mode="contained"
                        onPress={() => navigation.navigate("ApprovalList")}
                        buttonColor="#4f5f6f"
                        textColor="#ffffff"
                        contentStyle={{
                            paddingVertical: 8,
                        }}
                        labelStyle={{
                            fontSize: 16,
                            fontWeight: "bold",
                        }}
                        style={{ marginTop: 8, borderRadius: 12 }}
                    >
                        承認画面へ
                    </Button>
                </Surface>
            )}
            {/* サインアウトボタン */}
            <Surface
                elevation={4}
                style={{
                    alignSelf: "center",
                    width: "90%",
                    marginTop: 8,
                    marginBottom: 60,
                    borderRadius: 12,
                    overflow: "hidden",
                }}
            >
                <Button
                    mode="contained"
                    onPress={handleSignOut}
                    buttonColor="#4f5f6f"
                    textColor="#ffffff"
                    contentStyle={{
                        paddingVertical: 8,
                    }}
                    labelStyle={{
                        fontSize: 16,
                        fontWeight: "bold",
                        letterSpacing: 0.5,
                    }}
                    style={{
                        borderRadius: 12,
                    }}
                >
                    サインアウト
                </Button>
            </Surface>

            <FAB
                icon="plus"
                style={{
                    position: "absolute",
                    right: 20,
                    bottom: 90,
                }}
                onPress={() => navigation.navigate("ExpenseCreate")}
            />
        </View>
    );
}
