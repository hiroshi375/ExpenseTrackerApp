import { parse } from "csv-parse/sync";

import { transactionCsvColumns as columns } from "../../data/transactionCsvColumns";
export { columns };
export const incomeCategories = { SALARY: "給与", SIDE_INCOME: "副収入", OTHER: "その他", UNCATEGORIZED: "未分類" } as const;
export const uncategorized = "未分類";
export const archivedSuffix = "（アーカイブ済み）";
const formula = /^(?:'|[\t\r\n]|\s*[=+\-@＝＋－＠])/u;

export const protect = (s: string) => formula.test(s) ? "'" + s : s;
export const restore = (s: string) => s.startsWith("'") && formula.test(s.slice(1)) ? s.slice(1) : s;

export function readCsv(csv: string): string[][] {
    if (Buffer.byteLength(csv) > 128 * 1024) throw new Error("CSVは128KB以下にしてください。");
    let records: string[][];
    try {
        records = parse(csv, { bom: true, relax_column_count: true, skip_empty_lines: true });
    } catch {
        throw new Error("CSVの区切りや引用符を確認してください。");
    }
    const [header, ...rows] = records;
    if (header?.length !== columns.length || columns.some((key, index) => key !== header[index])) {
        throw new Error("CSVの見出しが取込形式に一致しません。");
    }
    if (!rows.length || rows.length > 150) throw new Error("CSVは1〜150明細にしてください。");
    return rows;
}

export function writeCsv(rows: string[][]) {
    const line = (row: string[]) => row.map((s) => '"' + s.replace(/"/g, '""') + '"').join(",");
    return "\uFEFF" + [columns, ...rows].map(line).join("\r\n") + "\r\n";
}

export function isDate(s: string) {
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(s)) return false;
    const date = new Date(s + "T00:00:00.000Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === s;
}
