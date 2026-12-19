import { useState } from "react";
import { Keyboard, ScrollView, StyleSheet, View } from "react-native";
import { Button, Dialog, IconButton, Portal, RadioButton, Searchbar, Text, TextInput } from "react-native-paper";
import CalendarDatePicker from "./CalendarDatePicker";
import { formatCategoryLabel, type GroupCategoryItem } from "../services/categoryLabels";
import { normalizeExpenseFilterDateInput, validateExpenseDateRange, type ExpenseSearchFilters } from "../services/expenseSearch";

type Conditions = Omit<ExpenseSearchFilters, "keyword">;

export function hasExpenseSearchFilters(filters: ExpenseSearchFilters) {
    return Boolean(filters.keyword?.trim() || filters.fromDate || filters.toDate || filters.categoryId);
}

export default function ExpenseSearchControls({ filters, categories, onChange }: {
    filters: ExpenseSearchFilters;
    categories: GroupCategoryItem[] | null;
    onChange: (filters: ExpenseSearchFilters) => void;
}) {
    const [editing, setEditing] = useState(false);
    const hasDates = filters.fromDate || filters.toDate;
    const categoryLabel = filters.categoryId && categories
        ? formatCategoryLabel(filters.categoryId, categories)
        : undefined;
    return (
        <View style={styles.controls}>
            <View style={styles.actions}>
                <Searchbar
                    accessibilityLabel="件名・店舗名を検索"
                    placeholder="件名・店舗名を検索"
                    value={filters.keyword ?? ""}
                    onChangeText={(keyword) => onChange({ ...filters, keyword })}
                    style={styles.search}
                    inputStyle={styles.searchInput}
                />
                <IconButton icon="filter-variant" accessibilityLabel="絞り込み"
                    style={styles.actionIcon} onPress={() => setEditing(true)} />
                {hasExpenseSearchFilters(filters) && (
                    <IconButton icon="filter-off-outline" accessibilityLabel="条件を解除"
                        style={styles.actionIcon} onPress={() => onChange({})} />
                )}
            </View>
            {hasDates && <Text variant="bodySmall">取引日 {filters.fromDate ?? "指定なし"} ～ {filters.toDate ?? "指定なし"}</Text>}
            {categoryLabel && <Text variant="bodySmall">カテゴリ {categoryLabel}</Text>}
            {editing && <FilterDialog
                conditions={filters}
                categories={categories}
                onClose={() => setEditing(false)}
                onApply={(conditions) => {
                    onChange({ keyword: filters.keyword, ...conditions });
                    setEditing(false);
                }}
            />}
        </View>
    );
}

function FilterDialog({ conditions, categories, onClose, onApply }: {
    conditions: Conditions;
    categories: GroupCategoryItem[] | null;
    onClose: () => void;
    onApply: (conditions: Conditions) => void;
}) {
    const [fromDate, setFromDate] = useState(conditions.fromDate ?? "");
    const [toDate, setToDate] = useState(conditions.toDate ?? "");
    const [categoryId, setCategoryId] = useState(conditions.categoryId ?? "");
    const [error, setError] = useState("");
    const [calendar, setCalendar] = useState<"from" | "to">();

    function openCalendar(target: "from" | "to") {
        Keyboard.dismiss();
        setCalendar(target);
    }

    function apply() {
        try {
            const dates = validateExpenseDateRange({ fromDate, toDate });
            onApply({ ...dates, categoryId: categoryId || undefined });
        } catch (error) {
            setError(error instanceof Error ? error.message : "日付を確認してください。");
        }
    }

    return (
        <Portal>
            <Dialog visible onDismiss={onClose}>
                <Dialog.Title>絞り込み</Dialog.Title>
                <Dialog.ScrollArea>
                    <ScrollView keyboardShouldPersistTaps="handled" style={styles.dialog}
                        contentContainerStyle={styles.dialogContent}>
                        <Text variant="titleSmall">取引日（日本時間）</Text>
                        <TextInput mode="outlined" label="開始日" placeholder="例：20261201"
                            keyboardType="number-pad" value={fromDate} onChangeText={setFromDate}
                            onBlur={() => setFromDate(normalizeExpenseFilterDateInput)}
                            right={<TextInput.Icon icon="calendar" accessibilityLabel="開始日のカレンダー"
                                forceTextInputFocus={false} onPress={() => openCalendar("from")} />} />
                        <TextInput mode="outlined" label="終了日" placeholder="例：20261231"
                            keyboardType="number-pad" value={toDate} onChangeText={setToDate}
                            onBlur={() => setToDate(normalizeExpenseFilterDateInput)}
                            right={<TextInput.Icon icon="calendar" accessibilityLabel="終了日のカレンダー"
                                forceTextInputFocus={false} onPress={() => openCalendar("to")} />} />
                        {!!error && <Text accessibilityRole="alert">{error}</Text>}
                        <Text variant="titleSmall">カテゴリ</Text>
                        {categories === null ? (
                            <Text>カテゴリを取得できませんでした。日付と件名・店舗名で検索できます。</Text>
                        ) : (
                            <RadioButton.Group value={categoryId} onValueChange={setCategoryId}>
                                <RadioButton.Item label="すべてのカテゴリ" value="" />
                                <RadioButton.Item label="未分類" value="default" />
                                {categories.map((category) => (
                                    <RadioButton.Item key={category.id} value={category.id}
                                        label={category.name + (category.archived ? "（アーカイブ済み）" : "")} />
                                ))}
                            </RadioButton.Group>
                        )}
                    </ScrollView>
                </Dialog.ScrollArea>
                <Dialog.Actions>
                    <Button onPress={onClose}>キャンセル</Button>
                    <Button onPress={apply}>適用</Button>
                </Dialog.Actions>
            </Dialog>
            {calendar && <CalendarDatePicker
                label={calendar === "from" ? "開始日を選択" : "終了日を選択"}
                value={calendar === "from" ? fromDate : toDate}
                onDismiss={() => setCalendar(undefined)}
                onSelect={calendar === "from" ? setFromDate : setToDate}
            />}
        </Portal>
    );
}

const styles = StyleSheet.create({
    controls: { marginHorizontal: 10, marginBottom: 6 },
    actions: { flexDirection: "row", alignItems: "center", columnGap: 2 },
    search: { flex: 1, height: 44 },
    searchInput: { minHeight: 44 },
    actionIcon: { width: 44, height: 44, margin: 0 },
    dialog: { maxHeight: 320 },
    dialogContent: { paddingVertical: 8, gap: 8 },
});
