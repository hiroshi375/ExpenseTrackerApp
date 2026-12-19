import { DatePickerModal, ja, registerTranslation } from "react-native-paper-dates";
import { parseExpenseFilterDate } from "../services/calendarDate";

registerTranslation("ja", ja);

function calendarDate(value: string): Date | undefined {
    try {
        const date = parseExpenseFilterDate(value);
        if (!date) return undefined;
        const [year, month, day] = date.split("-").map(Number);
        const localDate = new Date();
        localDate.setFullYear(year, month - 1, day);
        localDate.setHours(12, 0, 0, 0);
        return localDate;
    } catch {
        return undefined;
    }
}

function formatCalendarDate(date: Date) {
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

export default function CalendarDatePicker({ label, value, onDismiss, onSelect }: {
    label: string;
    value: string;
    onDismiss: () => void;
    onSelect: (value: string) => void;
}) {
    return (
        <DatePickerModal
            locale="ja"
            mode="single"
            visible
            inputEnabled={false}
            label={label}
            date={calendarDate(value)}
            onDismiss={onDismiss}
            onConfirm={({ date }) => {
                if (date) onSelect(formatCalendarDate(date));
                onDismiss();
            }}
        />
    );
}
