import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useRef, useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, View } from "react-native";
import {
    ActivityIndicator,
    Button,
    Card,
    Dialog,
    IconButton,
    Portal,
    useTheme,
    Text,
    TextInput,
} from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { RootStackParamList } from "../navigation/RootNavigator";
import {
    loadCurrentHouseholdGroupSelection,
    setCurrentHouseholdGroupId,
} from "../services/currentHouseholdGroupService";
import { renameHouseholdGroup, type HouseholdGroupListItem } from "../services/householdGroupService";

type Props = NativeStackScreenProps<
    RootStackParamList,
    "HouseholdGroupManagement"
>;

export default function HouseholdGroupManagementScreen({ navigation, route }: Props) {
    const { bottom } = useSafeAreaInsets();
    const { colors } = useTheme();
    const [groups, setGroups] = useState<HouseholdGroupListItem[]>([]);

    const [currentGroupId, setCurrentGroupIdState] = useState<string | null>(
        null,
    );

    const [loading, setLoading] = useState(true);
    const [selectingGroupId, setSelectingGroupId] = useState<string | null>(
        null,
    );

    const [renameTarget, setRenameTarget] = useState<HouseholdGroupListItem | null>(null);
    const [newName, setNewName] = useState("");
    const [renaming, setRenaming] = useState(false);
    const renameInFlight = useRef(false);

    const focusVersion = useRef(0);
    const selecting = useRef(false);
    const [loadFailed, setLoadFailed] = useState(false);

    const loadGroups = useCallback(async () => {
        const version = focusVersion.current;
        setLoading(true);
        setLoadFailed(false);
        setGroups([]);
        setCurrentGroupIdState(null);
        try {
            const selection = await loadCurrentHouseholdGroupSelection();
            if (focusVersion.current === version) {
                setGroups(selection.groups);
                setCurrentGroupIdState(selection.currentGroupId);
            }
        } catch (error) {
            console.error("[HouseholdGroupManagement] load error:", error);
            if (focusVersion.current === version) {
                setLoadFailed(true);
            }
        } finally {
            if (focusVersion.current === version) {
                setLoading(false);
            }
        }
    }, []);

    useFocusEffect(
        useCallback(() => {
            void loadGroups();
            return () => {
                focusVersion.current += 1;
                setRenameTarget(null);
            };
        }, [loadGroups]),
    );

    const handleSelectGroup = async (group: HouseholdGroupListItem) => {
        if (selecting.current) {
            return;
        }

        const version = focusVersion.current;
        selecting.current = true;
        setSelectingGroupId(group.groupId);
        try {
            const selection = await setCurrentHouseholdGroupId(group.groupId);
            if (focusVersion.current !== version) {
                return;
            }

            setGroups(selection.groups);
            setCurrentGroupIdState(selection.currentGroupId);

            if (selection.currentGroupId !== group.groupId) {
                Alert.alert(
                    "グループを選択できません",
                    "有効な所属グループを選び直してください。",
                );
                return;
            }

            if (route.params?.returnTo === "MonthlyExpenseDashboard") {
                const current = selection.groups.find(({ groupId }) => groupId === selection.currentGroupId);
                if (current) {
                    navigation.popTo("MonthlyExpenseDashboard", { groupId: current.groupId, groupName: current.name });
                }
                return;
            }
            navigation.popTo(route.params?.returnTo ?? "ExpenseList");
        } catch (error) {
            console.error("[HouseholdGroupManagement] select error:", error);
            if (focusVersion.current === version) {
                setGroups([]);
                setCurrentGroupIdState(null);
                setLoadFailed(true);
            }
        } finally {
            selecting.current = false;
            setSelectingGroupId(null);
        }
    };

    const handleRename = async () => {
        if (!renameTarget || !newName.trim() || renameInFlight.current) {
            return;
        }

        const version = focusVersion.current;
        renameInFlight.current = true;
        setRenaming(true);
        try {
            await renameHouseholdGroup(renameTarget.groupId, newName.trim());
            if (version === focusVersion.current) {
                setRenameTarget(null);
                await loadGroups();
            }
        } catch (error) {
            console.error("[HouseholdGroupManagement] rename error:", error);
            if (version === focusVersion.current) {
                Alert.alert("変更エラー", "グループ名を変更できませんでした。");
            }
        } finally {
            renameInFlight.current = false;
            setRenaming(false);
        }
    };

    if (loadFailed) {
        return (
            <View style={styles.center}>
                <Text>グループの所属を確認できませんでした。</Text>
                <Button onPress={() => void loadGroups()}>再試行</Button>
            </View>
        );
    }

    if (loading) {
        return (
            <View style={styles.center}>
                <ActivityIndicator size="large" />

                <Text style={styles.loadingText}>
                    グループを読み込んでいます...
                </Text>
            </View>
        );
    }

    return (
        <View style={styles.container}>
            <View style={styles.header}>
                <Text variant="bodyMedium" style={styles.description}>使用するグループを選択</Text>
                <Button mode="contained-tonal" compact icon="plus"
                    accessibilityLabel="新しいグループを作成"
                    contentStyle={styles.createButton}
                    onPress={() => navigation.navigate("HouseholdGroupCreate")}>
                    新規作成
                </Button>
            </View>

            <FlatList
                data={groups}
                keyExtractor={(item) => item.groupId}
                contentContainerStyle={
                    [groups.length === 0 ? styles.emptyList : styles.list, { paddingBottom: bottom + 8 }]
                }
                ListEmptyComponent={
                    <View style={styles.emptyContainer}>
                        <Text variant="titleMedium">
                            所属グループがありません
                        </Text>

                        <Text
                            variant="bodyMedium"
                            style={styles.emptyDescription}
                        >
                            新しい家計簿グループを作成してください。
                        </Text>
                    </View>
                }
                renderItem={({ item }) => {
                    const selected = item.groupId === currentGroupId;

                    const selecting = item.groupId === selectingGroupId;

                    return (
                        <Card mode="outlined" style={styles.card}>
                            <View style={styles.groupRow}>
                                <Pressable
                                    style={styles.groupSelect}
                                    accessibilityRole="radio"
                                    accessibilityLabel={`${item.name}、${formatRole(item.role)}`}
                                    accessibilityState={{ checked: selected, disabled: selectingGroupId !== null }}
                                    disabled={selectingGroupId !== null}
                                    onPress={() => void handleSelectGroup(item)}
                                >
                                    <View style={styles.indicator}>
                                        {selecting ? <ActivityIndicator size="small" /> : (
                                            <View style={[styles.radio, { borderColor: selected ? colors.primary : colors.outline }]}>
                                                {selected && <View style={[styles.radioDot, { backgroundColor: colors.primary }]} />}
                                            </View>
                                        )}
                                    </View>
                                    <View style={styles.groupContent}>
                                        <Text variant="titleSmall" style={styles.groupName} numberOfLines={1}>
                                            {item.name}
                                        </Text>
                                        <Text variant="bodySmall" numberOfLines={1}>
                                            {formatRole(item.role)}{selected ? " · 現在使用中" : ""}
                                        </Text>
                                    </View>
                                </Pressable>
                                {item.role === "OWNER" && (
                                    <IconButton icon="pencil-outline" mode="outlined"
                                        accessibilityLabel={`${item.name}のグループ名を変更`}
                                        style={styles.renameButton}
                                        onPress={() => {
                                            setRenameTarget(item);
                                            setNewName(item.name);
                                        }}
                                        disabled={selectingGroupId !== null}
                                    />
                                )}
                            </View>
                        </Card>
                    );
                }}
            />

            <Portal>
                <Dialog
                    visible={renameTarget !== null}
                    dismissable={!renaming}
                    dismissableBackButton={!renaming}
                    onDismiss={() => setRenameTarget(null)}
                >
                    <Dialog.Title>グループ名を変更</Dialog.Title>
                    <Dialog.Content>
                        <TextInput
                            label="グループ名"
                            value={newName}
                            onChangeText={setNewName}
                            disabled={renaming}
                        />
                    </Dialog.Content>
                    <Dialog.Actions>
                        <Button disabled={renaming} onPress={() => setRenameTarget(null)}>
                            キャンセル
                        </Button>
                        <Button
                            loading={renaming}
                            disabled={renaming || !newName.trim() || newName.trim() === renameTarget?.name}
                            onPress={handleRename}
                        >
                            保存
                        </Button>
                    </Dialog.Actions>
                </Dialog>
            </Portal>
        </View>
    );
}

function formatRole(role: HouseholdGroupListItem["role"]): string {
    switch (role) {
        case "OWNER":
            return "オーナー";

        case "ADMIN":
            return "管理者";

        case "APPROVER":
            return "承認者";

        case "MEMBER":
            return "メンバー";

        default:
            return role;
    }
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#f5f5f5",
    },

    center: {
        flex: 1,
        justifyContent: "center",
        alignItems: "center",
    },

    loadingText: {
        marginTop: 12,
    },

    header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 8 },
    description: { flex: 1 },
    createButton: { minHeight: 44 },
    list: { paddingHorizontal: 12 },
    emptyList: {
        flexGrow: 1,
    },

    emptyContainer: {
        flex: 1,
        justifyContent: "center",
        alignItems: "center",
        padding: 24,
    },

    emptyDescription: {
        marginTop: 8,
        textAlign: "center",
        color: "#666666",
    },

    card: { marginTop: 4 },
    groupRow: { flexDirection: "row", alignItems: "center" },
    groupSelect: { flex: 1, minHeight: 48, flexDirection: "row", alignItems: "center", paddingVertical: 4 },
    indicator: { width: 44, alignItems: "center", justifyContent: "center" },
    radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, alignItems: "center", justifyContent: "center" },
    radioDot: { width: 8, height: 8, borderRadius: 4 },
    groupContent: { flex: 1, paddingRight: 4 },
    groupName: { fontWeight: "700" },
    renameButton: { width: 44, height: 44, margin: 2 },
});
