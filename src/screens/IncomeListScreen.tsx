import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Card, Text } from "react-native-paper";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { loadCurrentHouseholdGroupSelection } from "../services/currentHouseholdGroupService";
import { canEditIncome, incomeCategoryLabels, loadMonthlyGroupIncome, type GroupIncome } from "../services/groupIncomeService";
import type { HouseholdGroupListItem } from "../services/householdGroupService";
import { getCurrentUser } from "aws-amplify/auth";

type Props = NativeStackScreenProps<RootStackParamList, "IncomeList">;
const yen = new Intl.NumberFormat("ja-JP").format;

export default function IncomeListScreen({ navigation, route }: Props) {
    const { groupId, groupName, userId, month, savedIncomeId } = route.params;
    const [loaded, setResult] = useState<{ attempt: number; role: HouseholdGroupListItem["role"]; items: GroupIncome[] }>();
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const result = loaded?.attempt === attempt ? loaded : undefined;
    const retry = useCallback(() => setAttempt(value => value + 1), []);
    const [year, monthNumber] = month.split("-").map(Number);

    useFocusEffect(useCallback(() => {
        let active = true;
        setResult(undefined);
        setFailed(false);
        (async () => {
            const selection = await loadCurrentHouseholdGroupSelection();
            const group = selection.groups.find(item => item.groupId === groupId);
            if (!group || selection.currentGroupId !== groupId || (await getCurrentUser()).userId !== userId) {
                throw new Error("Group selection changed");
            }
            const items = await loadMonthlyGroupIncome(groupId, month, savedIncomeId);
            const currentUser = await getCurrentUser();
            if (active && currentUser.userId === userId) setResult({ attempt, items, role: group.role });
        })().catch(() => { if (active) setFailed(true); });
        return () => { active = false; };
    }, [attempt, groupId, month, savedIncomeId, userId]));

    return (
        <ScrollView contentContainerStyle={styles.content}
            refreshControl={<RefreshControl refreshing={!result && !failed && attempt > 0} onRefresh={retry} />}>
            <Text variant="titleMedium">{groupName}</Text>
            <Text variant="bodyMedium">{year}年{monthNumber}月</Text>
            {failed ? <>
                <Text accessibilityRole="alert">収入明細を取得できませんでした。</Text>
                <Button onPress={retry}>再試行</Button>
            </> : !result ? <ActivityIndicator accessibilityLabel="収入明細を読み込み中" /> : <>
                {result.items.length === 0 && <Text>この月の収入はありません。</Text>}
                {result.items.map(item => (
                    <Card key={item.incomeId} mode="outlined">
                        <Card.Content style={styles.row}>
                            <View style={styles.details}>
                                <Text variant="titleSmall">{item.title}</Text>
                                <Text variant="bodyMedium">{yen(item.amount)}円</Text>
                                <Text variant="bodySmall">{item.receivedOn}　{incomeCategoryLabels[item.category]}</Text>
                            </View>
                            {canEditIncome(item, userId, result.role) &&
                                <Button mode="outlined" icon="pencil-outline" accessibilityLabel={`${item.title}を編集`}
                                    onPress={() => navigation.push("IncomeCreate", {
                                        groupId, groupName, userId, incomeId: item.incomeId, returnToIncomeList: true,
                                    })}>編集</Button>}
                        </Card.Content>
                    </Card>
                ))}
            </>}
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    content: { padding: 16, gap: 10 },
    row: { flexDirection: "row", alignItems: "center", gap: 8 },
    details: { flex: 1, gap: 4 },
});
