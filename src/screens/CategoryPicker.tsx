import { useState } from "react";
import { ScrollView, View } from "react-native";
import { Button, Dialog, Portal, RadioButton, Text } from "react-native-paper";
import { formatCategoryLabel, type GroupCategoryItem } from "../services/categoryLabels";

export default function CategoryPicker({ value, items, onChange, categoryHint }: {
    value?: string | null;
    items?: GroupCategoryItem[];
    onChange?: (categoryId: string) => void;
    categoryHint?: string;
}) {
    const [open, setOpen] = useState(false);
    const options = items?.filter((item) => !item.archived) ?? [];
    const label = !items && value && value !== "default"
        ? "取得できていません"
        : formatCategoryLabel(value, items ?? []);
    const checked = options.some((item) => item.id === value) ? value : undefined;
    return (
        <View style={{ marginTop: 10 }}>
            {onChange && items ? (
                <Button mode="outlined" icon="tag-outline" onPress={() => setOpen(true)}>
                    カテゴリ · {label}
                </Button>
            ) : <Text>カテゴリ · {label}</Text>}
            {categoryHint && categoryHint !== "other" && categoryHint !== "default" && (
                <Text variant="bodySmall" style={{ marginTop: 4 }}>OCRの候補 · {categoryHint}</Text>
            )}
            {open && onChange && items && (
                <Portal>
                    <Dialog visible onDismiss={() => setOpen(false)}>
                        <Dialog.Title>カテゴリを選択</Dialog.Title>
                        <Dialog.ScrollArea>
                          <ScrollView style={{ maxHeight: 350 }}>
                            <RadioButton.Group value={checked ?? ((!value || value === "default") ? "default" : "")}
                                onValueChange={(id) => { onChange(id); setOpen(false); }}>
                                <RadioButton.Item label="未分類" value="default" />
                                {options.map(({ id, name }) => <RadioButton.Item key={id} label={name} value={id} />)}
                            </RadioButton.Group>
                          </ScrollView>
                        </Dialog.ScrollArea>
                        <Dialog.Actions>
                            <Button onPress={() => setOpen(false)}>キャンセル</Button>
                        </Dialog.Actions>
                    </Dialog>
                </Portal>
            )}
        </View>
    );
}
