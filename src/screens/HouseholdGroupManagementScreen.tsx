import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useRef, useState } from "react";
import { Alert, FlatList, StyleSheet, View } from "react-native";
import {
    ActivityIndicator,
    Button,
    Card,
    Dialog,
    Portal,
    RadioButton,
    Text,
    TextInput,
} from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";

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

export default function HouseholdGroupManagementScreen({ navigation }: Props) {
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

            Alert.alert("グループを変更しました", `「${group.name}」を使用します。`);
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
                <Text variant="titleLarge">家計簿グループ</Text>

                <Text variant="bodyMedium" style={styles.description}>
                    使用する家計簿グループを選択してください。
                </Text>
            </View>

            <FlatList
                data={groups}
                keyExtractor={(item) => item.groupId}
                contentContainerStyle={
                    groups.length === 0 ? styles.emptyList : styles.list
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
                        <Card
                            mode={selected ? "elevated" : "outlined"}
                            style={styles.card}
                            onPress={() => {
                                void handleSelectGroup(item);
                            }}
                        >
                            <Card.Content>
                                <View style={styles.groupRow}>
                                    <RadioButton
                                        value={item.groupId}
                                        status={
                                            selected ? "checked" : "unchecked"
                                        }
                                        onPress={() => {
                                            void handleSelectGroup(item);
                                        }}
                                        disabled={selectingGroupId !== null}
                                    />

                                    <View style={styles.groupContent}>
                                        <Text
                                            variant="titleMedium"
                                            style={styles.groupName}
                                        >
                                            {item.name}
                                        </Text>

                                        <Text variant="bodySmall">
                                            権限：
                                            {formatRole(item.role)}
                                        </Text>

                                        {selected && (
                                            <Text
                                                variant="bodySmall"
                                                style={styles.currentLabel}
                                            >
                                                現在使用中
                                            </Text>
                                        )}

                                        {selecting && (
                                            <ActivityIndicator
                                                size="small"
                                                style={styles.selecting}
                                            />
                                        )}
                                    </View>
                                </View>
                                {item.role === "OWNER" && (
                                    <Button
                                        onPress={() => {
                                            setRenameTarget(item);
                                            setNewName(item.name);
                                        }}
                                        disabled={selectingGroupId !== null}
                                    >
                                        グループ名を変更
                                    </Button>
                                )}
                            </Card.Content>
                        </Card>
                    );
                }}
            />

            <SafeAreaView edges={["bottom"]} style={styles.footer}>
                <Button
                    mode="contained"
                    icon="plus"
                    onPress={() => navigation.navigate("HouseholdGroupCreate")}
                    contentStyle={{
                        paddingVertical: 6,
                    }}
                >
                    新しいグループを作成
                </Button>
            </SafeAreaView>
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

    header: {
        paddingHorizontal: 16,
        paddingTop: 16,
        paddingBottom: 8,
    },

    description: {
        marginTop: 6,
        color: "#666666",
    },

    list: {
        paddingHorizontal: 16,
        paddingBottom: 16,
    },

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

    card: {
        marginTop: 10,
    },

    groupRow: {
        flexDirection: "row",
        alignItems: "center",
    },

    groupContent: {
        flex: 1,
        marginLeft: 4,
    },

    groupName: {
        fontWeight: "700",
    },

    currentLabel: {
        marginTop: 4,
        color: "#1976d2",
        fontWeight: "700",
    },

    selecting: {
        marginTop: 6,
        alignSelf: "flex-start",
    },

    footer: {
        paddingHorizontal: 16,
        paddingTop: 10,
        paddingBottom: 24,
        backgroundColor: "#ffffff",
    },
});
