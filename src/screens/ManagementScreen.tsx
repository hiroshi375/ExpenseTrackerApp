import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { loadCurrentHouseholdGroupSelection } from "../services/currentHouseholdGroupService";
import type { HouseholdGroupListItem } from "../services/householdGroupService";
import PrimaryNavigation from "./PrimaryNavigation";

export default function ManagementScreen({ navigation }: NativeStackScreenProps<RootStackParamList, "Management">) {
    const [group, setGroup] = useState<HouseholdGroupListItem>();
    useFocusEffect(useCallback(() => {
        let active = true;
        setGroup(undefined);
        loadCurrentHouseholdGroupSelection().then(({ groups, currentGroupId }) => {
            if (active) setGroup(groups.find((item) => item.groupId === currentGroupId));
        }).catch(() => { if (active) setGroup(undefined); });
        return () => { active = false; };
    }, []));
    return (
        <View style={styles.page}>
            <ScrollView contentContainerStyle={styles.content}>
                <Text variant="titleMedium">{group?.name ?? "使用するグループを選択してください。"}</Text>
                <Button mode="outlined" icon="account-group-outline"
                    onPress={() => navigation.navigate("HouseholdGroupManagement", { returnTo: "Management" })}>
                    家計簿グループ管理
                </Button>
                <Button mode="outlined" icon="tag-outline" disabled={!group}
                    onPress={() => group && navigation.navigate("GroupCategoryManagement", { groupId: group.groupId, groupName: group.name })}>
                    カテゴリ管理
                </Button>
                {group && (group.role === "OWNER" || group.role === "ADMIN") && (
                    <Button mode="outlined" icon="file-delimited-outline"
                        onPress={() => navigation.navigate("TransactionCsv", { groupId: group.groupId })}>
                        CSV入出力
                    </Button>
                )}
                {group && (group.role === "OWNER" || group.role === "ADMIN") && (
                    <Button mode="outlined" icon="calendar-sync-outline"
                        onPress={() => navigation.navigate("RecurringExpenses", { groupId: group.groupId })}>
                        定期支出
                    </Button>
                )}
            </ScrollView>
            <PrimaryNavigation navigation={navigation} current="Management" />
        </View>
    );
}

const styles = StyleSheet.create({ page: { flex: 1 }, content: { padding: 16, gap: 12 } });
