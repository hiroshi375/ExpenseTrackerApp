import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { fetchUserAttributes, getCurrentUser, signOut } from "aws-amplify/auth";
import { useCallback, useRef, useState } from "react";
import { Alert, AppState, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Dialog, Portal, Text } from "react-native-paper";
import { canReviewGroupExpenses } from "../../amplify/data/expenseReviewRoles";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { loadCurrentHouseholdGroupSelection } from "../services/currentHouseholdGroupService";
import { getCurrentDateInJapan, summarizeHomeFinances } from "../services/homeFinances";
import type { HouseholdGroupListItem } from "../services/householdGroupService";
import { loadMonthlyGroupIncome, type GroupIncome } from "../services/groupIncomeService";
import { loadMonthlyExpenseSummary, type MonthlyExpenseSummary } from "../services/monthlyExpenseSummaryService";
import BalanceRing from "./BalanceRing";
import CategoryBreakdownCard from "./CategoryBreakdownCard";
import PrimaryNavigation from "./PrimaryNavigation";

type Props = NativeStackScreenProps<RootStackParamList, "Home">;
const roleLabels = {
    OWNER: "オーナー",
    ADMIN: "管理者",
    APPROVER: "承認者",
    MEMBER: "メンバー",
} satisfies Record<HouseholdGroupListItem["role"], string>;

type HomeData = { group: HouseholdGroupListItem | undefined; userId: string; attempt: number; month: string; summary?: MonthlyExpenseSummary; income?: GroupIncome[] };

export default function HomeScreen({ navigation, route }: Props) {
    const month = route.params?.month ?? getCurrentDateInJapan().slice(0, 7);
    const [year, monthNumber] = month.split("-").map(Number);
    const savedIncome = route.params?.savedIncome;
    const [loaded, setData] = useState<HomeData>();
    const [account, setAccount] = useState<{ label: string; userId: string; attempt: number }>();
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const refresh = useCallback(() => setAttempt((value) => value + 1), []);
    const data = loaded?.attempt === attempt && loaded.month === month ? loaded : undefined;
    const [confirmSignOut, setConfirmSignOut] = useState(false);
    const [signingOut, setSigningOut] = useState(false);
    const signOutPending = useRef(false);

    useFocusEffect(useCallback(() => {
        let active = true;
        setData(undefined);
        setAccount(undefined);
        setFailed(false);
        const subscription = AppState.addEventListener("change", (state) => {
            if (state === "active") refresh();
        });
        (async () => {
            const { userId, username, signInDetails } = await getCurrentUser();
            if (!active) return;
            const loginId = signInDetails?.loginId;
            setAccount({ label: loginId || username, userId, attempt });
            if (!loginId) {
                void fetchUserAttributes().then(async ({ email }) => {
                    if (email && active && (await getCurrentUser()).userId === userId && active) {
                        setAccount({ label: email, userId, attempt });
                    }
                }).catch(() => { /* The sign-in name remains available if attributes cannot be loaded. */ });
            }
            const selection = await loadCurrentHouseholdGroupSelection();
            const group = selection.groups.find((item) => item.groupId === selection.currentGroupId);
            const currentUser = await getCurrentUser();
            if (!active || currentUser.userId !== userId) return;
            setData({ group, userId, attempt, month });
            if (!group) return;
            const savedIncomeId = savedIncome?.groupId === group.groupId && savedIncome.userId === userId
                ? savedIncome.incomeId : undefined;
            const [summary, income] = await Promise.all([
                loadMonthlyExpenseSummary(group.groupId, month),
                loadMonthlyGroupIncome(group.groupId, month, savedIncomeId),
            ]);
            if (!active) return;
            const latestUser = await getCurrentUser();
            if (!active || latestUser.userId !== userId) return;
            setData({ group, userId, attempt, month, summary, income });
        })().catch(() => { if (active) setFailed(true); });
        return () => {
            active = false;
            subscription.remove();
        };
    }, [month, attempt, refresh, savedIncome]));

    const group = data?.group;
    const accountLabel = account?.attempt === attempt && (!data || data.userId === account.userId)
        ? account.label : undefined;
    const roleLabel = group ? `${roleLabels[group.role]}（${group.role}）`
        : data ? "グループ未選択" : failed ? "確認できませんでした" : "確認中";
    const groupRoute = group ? { groupId: group.groupId, groupName: group.name } : undefined;
    const monthlyIncome = data?.income;
    const finances = group && data?.summary?.month === month && monthlyIncome
        ? summarizeHomeFinances(data.summary, monthlyIncome, group.groupId) : undefined;
    const loading = !failed && (!data || (group !== undefined && !finances));

    async function submitSignOut() {
        if (signOutPending.current) return;
        signOutPending.current = true;
        setSigningOut(true);
        try {
            await AsyncStorage.removeItem("expense-tracker-navigation-state-v1");
            await signOut();
            setConfirmSignOut(false);
        } catch {
            Alert.alert("サインアウト", "サインアウトできませんでした。");
        } finally {
            signOutPending.current = false;
            setSigningOut(false);
        }
    }

    return (
        <View style={styles.page}>
            <ScrollView contentContainerStyle={styles.content}
                refreshControl={<RefreshControl refreshing={loading && attempt > 0} onRefresh={refresh} />}>
                <View style={styles.session}>
                    <Text variant="labelSmall">サインイン中</Text>
                    <Text variant="titleSmall" selectable>{accountLabel ?? (failed ? "確認できませんでした" : "確認中")}</Text>
                    <Text variant="bodySmall">グループ権限　{roleLabel}</Text>
                </View>
                <View style={styles.actions}>
                    <Button mode="outlined" icon="account-group-outline"
                        onPress={() => navigation.navigate("HouseholdGroupManagement", { returnTo: "Home" })}>
                        {group?.name ?? "グループを選択"}
                    </Button>
                    <Text variant="titleMedium">{year}年{monthNumber}月</Text>
                </View>
                {failed ? <>
                    <Text accessibilityRole="alert">収支を取得できませんでした。</Text>
                    <Button onPress={refresh}>再試行</Button>
                </> : loading ? <ActivityIndicator accessibilityLabel="収支を読み込み中" />
                    : !group ? <Text>使用する家計簿グループを選択してください。</Text> : null}

                {finances && <>
                    <BalanceRing finances={finances} />
                    <CategoryBreakdownCard kind="income" items={finances.incomeCategories} />
                    <CategoryBreakdownCard kind="expense" items={finances.expenseCategories} />
                </>}
                {groupRoute && group && data && <>
                    <View style={styles.actions}>
                        <Button mode="contained" icon="plus" onPress={() => navigation.navigate("ExpenseCreate")}>支出を登録</Button>
                        <Button mode="outlined" icon="plus"
                            onPress={() => navigation.navigate("IncomeCreate", { ...groupRoute, userId: data.userId })}>
                            収入を登録
                        </Button>
                    </View>
                    <HomeAction icon="format-list-bulleted" color="#505483" onPress={() => navigation.navigate("IncomeList", {
                        ...groupRoute, userId: data.userId, month,
                        savedIncomeId: savedIncome?.groupId === group.groupId && savedIncome.userId === data.userId
                            ? savedIncome.incomeId : undefined,
                    })}>収入明細</HomeAction>
                    <HomeAction icon="chart-donut" color="#58417d"
                        onPress={() => navigation.navigate("MonthlyExpenseDashboard", groupRoute)}>月間ダッシュボード</HomeAction>
                    {canReviewGroupExpenses(group.role) &&
                        <HomeAction icon="clipboard-check-outline" color="#286258"
                            onPress={() => navigation.navigate("ApprovalList")}>経費承認</HomeAction>}
                </>}
                <View style={styles.account}>
                    <HomeAction icon="account-outline" color="#394e71"
                        onPress={() => navigation.navigate("Profile")}>プロフィール登録</HomeAction>
                    <HomeAction icon="logout" color="#784053"
                        onPress={() => setConfirmSignOut(true)}>サインアウト</HomeAction>
                </View>
            </ScrollView>
            <PrimaryNavigation navigation={navigation} current="Home" />
            <Portal>
                <Dialog visible={confirmSignOut} dismissable={!signingOut} onDismiss={() => setConfirmSignOut(false)}>
                    <Dialog.Title>サインアウトしますか？</Dialog.Title>
                    <Dialog.Actions>
                        <Button disabled={signingOut} onPress={() => setConfirmSignOut(false)}>キャンセル</Button>
                        <Button loading={signingOut} disabled={signingOut} onPress={() => void submitSignOut()}>サインアウト</Button>
                    </Dialog.Actions>
                </Dialog>
            </Portal>
        </View>
    );
}

function HomeAction({ icon, color, children, onPress }: {
    icon: string; color: string; children: string; onPress: () => void;
}) {
    return (
        <Button mode="elevated" icon={icon} buttonColor={color} textColor="#ffffff"
            style={styles.homeAction} contentStyle={styles.homeActionContent}
            labelStyle={styles.homeActionLabel} onPress={onPress}>
            {children}
        </Button>
    );
}

const styles = StyleSheet.create({
    page: { flex: 1 },
    content: { padding: 16, gap: 12 },
    actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
    session: { gap: 3 },
    account: { gap: 10, marginTop: 8 },
    homeAction: { borderRadius: 13 },
    homeActionContent: { minHeight: 48, justifyContent: "flex-start", paddingHorizontal: 8 },
    homeActionLabel: { fontWeight: "700", marginVertical: 7 },
});
