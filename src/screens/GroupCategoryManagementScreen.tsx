import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useRef, useState } from "react";
import { Alert, FlatList, View } from "react-native";
import { ActivityIndicator, Button, Card, Dialog, Portal, Text, TextInput } from "react-native-paper";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { formatCategoryLabel } from "../services/categoryLabels";
import { changeCategoryArchiveStatus, saveGroupCategory } from "../services/groupCategoryService";
import { useGroupCategories } from "../services/useGroupCategories";

export default function GroupCategoryManagementScreen({
    route,
}: NativeStackScreenProps<RootStackParamList, "GroupCategoryManagement">) {
    const { groupId, groupName } = route.params;
    const { items, canManage, loading, failed, reload } = useGroupCategories(groupId);
    const [editing, setEditing] = useState<{ id?: string; name: string; color: string }>();
    const [saving, setSaving] = useState(false);
    const validColor = !editing?.color.trim() || /^#[0-9a-f]{6}$/i.test(editing.color.trim());
    const pending = useRef(false);

    async function apply(action: () => Promise<void>) {
        if (pending.current || !canManage) return;
        pending.current = true;
        setSaving(true);
        try {
            await action();
            setEditing(undefined);
        } catch (error) {
            Alert.alert("カテゴリ管理", error instanceof Error ? error.message : "変更できませんでした。");
        } finally {
            reload();
            pending.current = false;
            setSaving(false);
        }
    }

    return (
        <View style={{ flex: 1, padding: 16 }}>
            <Text variant="titleLarge" style={{ marginBottom: 12 }}>{groupName}</Text>
            {loading && <ActivityIndicator />}
            {failed && <>
                <Text>カテゴリを取得できませんでした。</Text>
                <Button onPress={reload}>再試行</Button>
            </>}
            {canManage && <Button mode="contained" icon="plus" disabled={saving}
                onPress={() => setEditing({ name: "", color: "" })}>カテゴリを追加</Button>}
            {items && (
                <FlatList data={items} keyExtractor={(item) => item.id}
                    contentContainerStyle={{ paddingBottom: 32 }}
                    ListEmptyComponent={<Text style={{ marginTop: 16 }}>カテゴリがありません。</Text>}
                    renderItem={({ item }) => (
                        <Card mode="outlined" style={{ marginTop: 12 }}>
                            <Card.Title title={formatCategoryLabel(item.id, [item])} titleNumberOfLines={2} subtitle={item.color ?? undefined} />
                            {canManage && (
                                <Card.Actions>
                                    {!item.archived && <Button disabled={saving}
                                        onPress={() => setEditing({ id: item.id, name: item.name, color: item.color ?? "" })}>編集</Button>}
                                    <Button disabled={saving} onPress={() => {
                                        const label = item.archived ? "復元" : "アーカイブ";
                                        Alert.alert(label, item.name, [
                                            { text: "キャンセル", style: "cancel" },
                                            { text: label, onPress: () => void apply(() => changeCategoryArchiveStatus(groupId, item)) },
                                        ]);
                                    }}>{item.archived ? "復元" : "アーカイブ"}</Button>
                                </Card.Actions>
                            )}
                        </Card>
                    )}
                />
            )}
            {editing && canManage && (
                <Portal>
                    <Dialog visible dismissable={!saving} onDismiss={() => setEditing(undefined)}>
                        <Dialog.Title>{editing.id ? "カテゴリを編集" : "カテゴリを追加"}</Dialog.Title>
                        <Dialog.Content>
                            <TextInput label="カテゴリ名" defaultValue={editing.name} mode="outlined"
                                autoCapitalize="none" autoCorrect={false} editable={!saving}
                                onChangeText={(name) => setEditing((draft) => draft && { ...draft, name })} />
                            <TextInput label="色（任意、#RRGGBB）" value={editing.color} mode="outlined"
                                editable={!saving} autoCapitalize="none" error={!validColor}
                                onChangeText={(color) => setEditing({ ...editing, color })} />
                        </Dialog.Content>
                        <Dialog.Actions>
                            <Button disabled={saving} onPress={() => setEditing(undefined)}>キャンセル</Button>
                            <Button loading={saving} disabled={saving || !editing.name.trim() || !validColor}
                                onPress={() => void apply(() => saveGroupCategory(groupId, editing.name.trim(), editing.color.trim() || null, editing.id))}>
                                保存
                            </Button>
                        </Dialog.Actions>
                    </Dialog>
                </Portal>
            )}
        </View>
    );
}
