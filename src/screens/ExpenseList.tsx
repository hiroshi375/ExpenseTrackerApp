import "../config/amplifyInit";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { useCallback, useMemo, useRef, useState } from "react";
import {
    FlatList,
    RefreshControl,
    StyleSheet,
    View,
} from "react-native";
import { Button, Card, FAB, Text, useTheme } from "react-native-paper";
import { canReviewGroupExpenses } from "../../amplify/data/expenseReviewRoles";
import type { Schema } from "../../amplify/data/resource";
import type { RootStackParamList } from "../navigation/RootNavigator";

import { formatCategoryLabel, type GroupCategoryItem } from "../services/categoryLabels";
import { listGroupCategories } from "../services/groupCategoryService";
import { filterGroupExpenses, formatExpenseDateInJapan, type ExpenseSearchFilters } from "../services/expenseSearch";
import { listSelectedGroupExpenses } from "../services/groupExpenseListService";

import PrimaryNavigation from "./PrimaryNavigation";
import ExpenseSearchControls, { hasExpenseSearchFilters } from "./ExpenseSearchControls";
import { formatExpenseApprovalState, getExpenseApprovalColor } from "./expenseApprovalLabels";

const client = generateClient<Schema>();

type Props = NativeStackScreenProps<RootStackParamList, "ExpenseList">;

export default function ExpenseList({ navigation }: Props) {
    const { dark, colors } = useTheme();
    type ExpenseRow = Schema["GroupExpenseListItem"]["type"] & { userName: string };
    const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
    const [refreshing, setRefreshing] = useState(false);
    const [categoryItems, setCategoryItems] = useState<GroupCategoryItem[] | null>(null);
    const [groupId, setGroupId] = useState<string | null>(null);
    const [groupName, setGroupName] = useState<string | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [canApprove, setCanApprove] = useState(false);
    const [filters, setFilters] = useState<ExpenseSearchFilters>({});
    const filterScope = useRef<{ userId: string; groupId: string | null } | undefined>(undefined);
    const { items: filteredExpenses, categoryFilterUnavailable } = useMemo(
        () => filterGroupExpenses(expenses, filters, categoryItems),
        [expenses, filters, categoryItems],
    );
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
                const nextGroupId = group?.groupId ?? null;
                if (filterScope.current?.userId !== userId || filterScope.current.groupId !== nextGroupId) {
                    filterScope.current = { userId, groupId: nextGroupId };
                    setFilters({});
                }
                setGroupName(group?.name ?? null);
                setGroupId(nextGroupId);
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
            {groupId && <ExpenseSearchControls key={groupId} filters={filters}
                categories={categoryItems} onChange={setFilters} />}
            {groupId && categoryFilterUnavailable && (
                <Text style={{ marginHorizontal: 10 }}>
                    カテゴリ条件は保留中です。経費リストを下に引いて再取得してください。
                </Text>
            )}
            <View style={styles.toolbar}>
                <View style={styles.toolbarActions}>
                    <Button compact mode="elevated" icon="account-group-outline"
                        style={styles.toolbarPill} buttonColor="#574680" textColor="#ffffff" hitSlop={{ top: 5, bottom: 5 }}
                        contentStyle={styles.toolbarButton} labelStyle={styles.toolbarLabel}
                        onPress={() => navigation.navigate("HouseholdGroupManagement")}>
                        グループ管理
                    </Button>
                    {canApprove && (
                        <Button compact mode="elevated" icon="clipboard-check-outline"
                            style={styles.toolbarPill} buttonColor="#286258" textColor="#ffffff" hitSlop={{ top: 5, bottom: 5 }}
                            contentStyle={styles.toolbarButton} labelStyle={styles.toolbarLabel}
                            onPress={() => navigation.navigate("ApprovalList")}>
                            経費承認
                        </Button>
                    )}
                </View>
                <FAB icon="plus" size="small" style={styles.addButton} accessibilityLabel="支出を追加"
                    onPress={() => navigation.navigate("ExpenseCreate")} />
            </View>
            <FlatList
                keyboardShouldPersistTaps="handled"
                ListEmptyComponent={refreshing ? null : (
                    <View style={{ margin: 10 }}>
                        <Text>{loadFailed
                            ? "支出一覧を取得できませんでした。"
                            : groupName === null
                                ? "家計簿グループ管理で使用するグループを選択してください。"
                                : expenses.length > 0 && hasExpenseSearchFilters(filters)
                                    ? "条件に一致する支出がありません。"
                                    : "このグループに支出はありません。"}</Text>
                        {loadFailed && <Button onPress={fetchExpenses}>再試行</Button>}
                    </View>
                )}
                style={{ flex: 1 }}
                data={filteredExpenses}
                keyExtractor={(item) => item.id}
                refreshControl={
                    <RefreshControl
                        refreshing={refreshing}
                        onRefresh={fetchExpenses}
                    />
                }
                renderItem={({ item }) => {
                    const amount = formatAmount(item.amount);
                    const date = formatExpenseDateInJapan(item.transactionDate);
                    const category = categoryItems || !item.categoryId || item.categoryId === "default"
                        ? formatCategoryLabel(item.categoryId, categoryItems ?? [])
                        : "カテゴリ取得不可";
                    const metadata = [category, item.paymentMethod, item.userName, item.receiptImage ? "OCR" : null]
                        .filter(Boolean).join(" · ");
                    const approval = formatExpenseApprovalState(item.approvalState);
                    return (
                        <Card
                            mode="outlined"
                            onPress={() => navigation.navigate("ExpenseCreate", { expenseId: item.id })}
                            accessibilityLabel={[item.title, amount, item.storeName, date, metadata, approval].filter(Boolean).join("、")}
                            style={styles.card}
                        >
                            <Card.Content style={styles.cardContent}>
                                <View style={styles.row}>
                                    <Text numberOfLines={1} style={styles.title}>{item.title}</Text>
                                    <Text numberOfLines={1} style={styles.amount}>{amount}</Text>
                                </View>
                                <View style={styles.row}>
                                    <Text numberOfLines={1} style={styles.secondary}>{item.storeName}</Text>
                                    <Text numberOfLines={1} style={styles.date}>{date}</Text>
                                </View>
                                <View style={styles.row}>
                                    <Text numberOfLines={1} variant="bodySmall" style={styles.secondary}>{metadata}</Text>
                                    <Text numberOfLines={1} variant="bodySmall" style={[styles.approval, {
                                        color: getExpenseApprovalColor(item.approvalState, dark, colors.onSurfaceVariant),
                                    }]}>{approval}</Text>
                                </View>
                            </Card.Content>
                        </Card>
                    );
                }}
            />
            <PrimaryNavigation navigation={navigation} current="ExpenseList" />
        </View>
    );
}

const styles = StyleSheet.create({
    card: { marginHorizontal: 10, marginVertical: 2 },
    cardContent: { paddingHorizontal: 10, paddingVertical: 4 },
    row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", columnGap: 8 },
    title: { flex: 1, fontWeight: "600" },
    amount: { maxWidth: "48%", textAlign: "right", fontWeight: "600" },
    date: { maxWidth: "58%", textAlign: "right" },
    secondary: { flex: 1 },
    approval: { maxWidth: "55%", textAlign: "right", fontWeight: "600" },
    toolbar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, columnGap: 4 },
    toolbarActions: { flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 4 },
    toolbarPill: { borderRadius: 11, marginVertical: 5 },
    toolbarButton: { minHeight: 34 },
    toolbarLabel: { marginVertical: 2, marginHorizontal: 8, fontWeight: "600" },
    addButton: { elevation: 0 },
});
