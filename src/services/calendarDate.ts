export function normalizeExpenseFilterDateInput(value: string) {
    return value.normalize("NFKC").trim().replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
}

export function parseExpenseFilterDate(value: string | undefined) {
    const date = value && normalizeExpenseFilterDateInput(value);
    if (!date) return undefined;
    const parsed = new Date(date + "T00:00:00.000Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== date) {
        throw new Error("実在する日付を8桁（例：20261201）で入力してください。");
    }
    return date;
}
