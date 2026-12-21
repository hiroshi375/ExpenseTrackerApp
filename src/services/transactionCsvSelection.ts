type PreviewRow = { row: number; status: string; amount?: number | null; kind?: string | null };

export function isSelectableCsvRow(row: PreviewRow) {
    return ["READY", "POSSIBLE_DUPLICATE", "RETRY"].includes(row.status);
}

export function summarizeCsvSelection(rows: PreviewRow[], selection: number[]) {
    const active = new Set(selection);
    const totals = { count: 0, expense: 0, income: 0, duplicates: 0 };
    for (const row of rows) {
        if (!active.has(row.row) || !isSelectableCsvRow(row)) continue;
        totals.count += 1;
        if (row.kind === "expense" || row.kind === "income") totals[row.kind] += row.amount ?? 0;
        if (row.status === "POSSIBLE_DUPLICATE") totals.duplicates += 1;
    }
    return totals;
}

export function combineCsvPages(pages: string[]) {
    const [first, ...rest] = pages;
    const end = first?.indexOf("\r\n") ?? -1;
    if (end < 0) throw new Error("CSVの見出しを確認できませんでした。");
    const header = first.slice(0, end + 2);
    if (rest.some((page) => !page.startsWith(header))) throw new Error("CSVの見出しが一致しません。");
    return first + rest.map((page) => page.slice(header.length)).join("");
}
