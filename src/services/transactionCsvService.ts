import "../config/amplifyInit";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";
import { combineCsvPages } from "./transactionCsvSelection";

const client = generateClient<Schema>({ authMode: "userPool" });
export type CsvKind = "expense" | "income";
export type CsvRow = Schema["GroupTransactionCsvRow"]["type"];

export async function previewTransactionCsv(groupId: string, csv: string) {
    const { data, errors } = await client.queries.previewGroupTransactionCsv({ groupId, csv });
    if (!data || errors?.length) {
        const reason = errors?.[0]?.message;
        const validationMessages = ["CSVは128KB以下にしてください。", "CSVの区切りや引用符を確認してください。",
            "CSVの見出しが取込形式に一致しません。", "CSVは1〜150明細にしてください。",
            "既存明細の照合が上限を超えました。"];
        throw new Error(reason && validationMessages.includes(reason) ? reason : "CSVを確認できませんでした。権限や通信状態を確認してください。");
    }
    return data;
}

export async function importTransactionCsv(groupId: string, csv: string, expectedFingerprint: string, rows: number[]) {
    const { data, errors } = await client.mutations.importGroupTransactionCsv({ groupId, csv, expectedFingerprint, rows });
    if (!data || errors?.length || data.fingerprint !== expectedFingerprint) {
        throw new Error("登録結果を確認できませんでした。同じCSVで再試行できます。");
    }
    return data.rows;
}

export async function exportTransactionCsv(groupId: string, kind: CsvKind, month: string) {
    const pages: string[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
        const { data, errors } = await client.queries.exportGroupTransactionCsv({ groupId, kind, month, cursor });
        if (!data || errors?.length) throw new Error("CSVを出力できませんでした。権限や通信状態を確認してください。");
        pages.push(data.csv);
        cursor = data.nextCursor ?? undefined;
        if (cursor && cursors.has(cursor)) throw new Error("CSVをすべて取得できませんでした。");
        if (cursor) cursors.add(cursor);
    } while (cursor);
    return combineCsvPages(pages);
}
