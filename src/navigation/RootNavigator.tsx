import "../config/amplifyInit";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
    NavigationContainer,
    type InitialState,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import HomeScreen from "../screens/HomeScreen";
import IncomeFormScreen from "../screens/IncomeFormScreen";
import IncomeListScreen from "../screens/IncomeListScreen";
import ManagementScreen from "../screens/ManagementScreen";
import RecurringExpenseScreen from "../screens/RecurringExpenseScreen";
import TransactionCsvScreen from "../screens/TransactionCsvScreen";
import { getMyProfile } from "../services/profileService";
import ApprovalList from "../screens/ApprovalList";
import CreateProfileScreen from "../screens/CreateProfileScreen";
import ExpenseCreate from "../screens/ExpenseCreate";
import ExpenseList from "../screens/ExpenseList";
import ExpenseSplitCreate from "../screens/ExpenseSplitCreate";
import HouseholdGroupCreateScreen from "../screens/HouseholdGroupCreateScreen";
import HouseholdGroupManagementScreen from "../screens/HouseholdGroupManagementScreen";
import MonthlyExpenseDashboard from "../screens/MonthlyExpenseDashboard";
import GroupCategoryManagementScreen from "../screens/GroupCategoryManagementScreen";
import ReceiptCameraScreen from "../screens/ReceiptCameraScreen";

const NAVIGATION_STATE_KEY = "expense-tracker-navigation-state-v1";

export type SplitExpenseItem = {
    title: string;
    amount: number;
    categoryId?: string;
    description?: string;
};

export type RootStackParamList = {
    Home: { month?: string; savedIncome?: { groupId: string; userId: string; incomeId: string } } | undefined;
    Management: undefined;
    RecurringExpenses: { groupId: string };
    TransactionCsv: { groupId: string };
    IncomeList: { groupId: string; groupName: string; userId: string; month: string; savedIncomeId?: string };
    IncomeCreate: { groupId: string; groupName: string; userId: string; incomeId?: string; returnToIncomeList?: boolean };
    Profile: undefined;
    ExpenseList: undefined;
    ExpenseCreate:
        | {
              expenseId?: string;
              capturedImageUri?: string;
              capturedImageWidth?: number;
              capturedImageHeight?: number;
          }
        | undefined;
    HouseholdGroupManagement: { returnTo?: "Home" | "Management" | "MonthlyExpenseDashboard" } | undefined;
    MonthlyExpenseDashboard: { groupId: string; groupName: string };
    GroupCategoryManagement: { groupId: string; groupName: string };
    HouseholdGroupCreate: undefined;
    ApprovalList: undefined;
    ExpenseSplitCreate: {
        groupId?: string,
        receiptImagePath: string;
        receiptPreviewUri?: string;
        receiptTotal?: number;
        storeName?: string;
        paymentMethod?: string;
        transactionDate?: string;
        items: SplitExpenseItem[];
    };
    ReceiptCamera: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

export default function RootNavigator() {
    // -----------------------------
    // State
    // -----------------------------
    const [loading, setLoading] = useState(true);
    const [needsProfile, setNeedsProfile] = useState(false);

    // Navigation復元用
    const [navigationReady, setNavigationReady] = useState(false);
    const [initialNavigationState, setInitialNavigationState] = useState<
        InitialState | undefined
    >(undefined);

    // -----------------------------
    // 初回ログイン確認 + Navigation状態復元
    // -----------------------------
    useEffect(() => {
        const initialize = async () => {
            await Promise.all([checkProfile(), restoreNavigationState()]);
        };

        initialize();
    }, []);

    const checkProfile = async () => {
        try {
            if (!(await getMyProfile())) {
                setNeedsProfile(true);
                await AsyncStorage.removeItem(NAVIGATION_STATE_KEY);
            }
        } catch (e) {
            console.error(e);
        } finally {
            setLoading(false);
        }
    };

    const restoreNavigationState = async () => {
        try {
            const savedState = await AsyncStorage.getItem(NAVIGATION_STATE_KEY);

            if (savedState) {
                const state = JSON.parse(savedState) as InitialState;
                if (state.routes.length && !state.routes.some((route) => route.name === "Home")) {
                    setInitialNavigationState({
                        ...state,
                        index: (state.index ?? state.routes.length - 1) + 1,
                        routes: [{ name: "Home" }, ...state.routes],
                    });
                } else {
                    setInitialNavigationState(state);
                }
            }
        } catch (e) {
            console.error("Navigation state restore error:", e);

            // 壊れたstateが残っていると起動時に詰まるため削除
            await AsyncStorage.removeItem(NAVIGATION_STATE_KEY);
        } finally {
            setNavigationReady(true);
        }
    };

    // -----------------------------
    // Loading
    // -----------------------------
    if (loading || !navigationReady) {
        return (
            <View
                style={{
                    flex: 1,
                    justifyContent: "center",
                    alignItems: "center",
                }}
            >
                <ActivityIndicator />
            </View>
        );
    }

    // -----------------------------
    // 初回プロフィール登録
    // -----------------------------
    if (needsProfile) {
        return (
            <CreateProfileScreen
                onComplete={async () => {
                    await AsyncStorage.removeItem(NAVIGATION_STATE_KEY);
                    setInitialNavigationState(undefined);
                    setNeedsProfile(false);
                }}
            />
        );
    }

    // -----------------------------
    // Main Navigator
    // -----------------------------
    return (
        <NavigationContainer
            initialState={initialNavigationState}
            onStateChange={(state) => {
                AsyncStorage.setItem(
                    NAVIGATION_STATE_KEY,
                    JSON.stringify(state),
                ).catch((e) => {
                    console.error("Navigation state save error:", e);
                });
            }}
        >
            <Stack.Navigator initialRouteName="Home">
                <Stack.Screen name="Home" component={HomeScreen} options={{ title: "ホーム" }} />
                <Stack.Screen name="Management" component={ManagementScreen} options={{ title: "管理" }} />
                <Stack.Screen name="RecurringExpenses" component={RecurringExpenseScreen} options={{ title: "定期支出" }} />
                <Stack.Screen name="TransactionCsv" component={TransactionCsvScreen} options={{ title: "CSV入出力" }} />
                <Stack.Screen name="IncomeList" component={IncomeListScreen} options={{ title: "収入明細" }} />
                <Stack.Screen name="IncomeCreate" component={IncomeFormScreen} options={({ route }) => ({ title: route.params.incomeId === undefined ? "収入登録" : "収入を編集" })} />
                <Stack.Screen name="Profile" options={{ title: "プロフィール登録" }}>
                    {({ navigation }) => <CreateProfileScreen onComplete={() => navigation.popTo("Home")} />}
                </Stack.Screen>
                <Stack.Screen
                    name="ExpenseList"
                    component={ExpenseList}
                    options={{
                        title: "経費リスト",
                    }}
                />
                <Stack.Screen
                    name="ExpenseCreate"
                    component={ExpenseCreate}
                    options={{
                        title: "経費登録・更新",
                    }}
                />
                <Stack.Screen
                    name="ReceiptCamera"
                    component={ReceiptCameraScreen}
                    options={{
                        title: "レシート撮影",
                    }}
                />
                <Stack.Screen
                    name="ApprovalList"
                    component={ApprovalList}
                    options={{
                        title: "経費承認",
                    }}
                />
                <Stack.Screen
                    name="ExpenseSplitCreate"
                    component={ExpenseSplitCreate}
                    options={{ title: "経費分割登録" }}
                />
                <Stack.Screen
                    name="HouseholdGroupManagement"
                    component={HouseholdGroupManagementScreen}
                    options={{
                        title: "家計簿グループ管理",
                    }}
                />

                <Stack.Screen
                    name="MonthlyExpenseDashboard"
                    component={MonthlyExpenseDashboard}
                    options={{ title: "月間ダッシュボード" }}
                />
                <Stack.Screen
                    name="GroupCategoryManagement"
                    component={GroupCategoryManagementScreen}
                    options={{ title: "カテゴリ管理" }}
                />
                <Stack.Screen
                    name="HouseholdGroupCreate"
                    component={HouseholdGroupCreateScreen}
                    options={{
                        title: "家計簿グループ作成",
                    }}
                />
            </Stack.Navigator>
        </NavigationContainer>
    );
}
