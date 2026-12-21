import { createHash, randomUUID } from "node:crypto";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions, normalizeExpenseDetails } from "./expenseWrite";
import { activeCategoryConditions, listGroupCategories } from "./groupCategories";
import { handleIncome } from "./income";
import { listGroupExpenses } from "./listGroupExpenses";
import { archivedSuffix, columns, incomeCategories, isDate, protect, readCsv, restore, uncategorized, writeCsv } from "./transactionCsvFormat";

type Operation = "exportGroupTransactionCsv" | "previewGroupTransactionCsv" | "importGroupTransactionCsv";
export type TransactionCsvEvent = {
    [Name in Operation]: { fieldName: Name; identity: unknown; arguments: Schema[Name]["args"] };
}[Operation];
type Tables = { group: string; membership: string; category: string; transaction: string; request: string; registration: string; income: string };
type Category = { id: string; name: string; archived: boolean };
type Status = "READY" | "INVALID" | "ALREADY_IMPORTED" | "POSSIBLE_DUPLICATE" | "IMPORTED" | "RETRY";
type Detail = { kind: "expense" | "income"; date: string; title: string; amount: number; categoryId: string;
    storeName: string; paymentMethod: string; description: string };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function comparisonKey(kind: string, date: string, title: string, amount: number) {
    return JSON.stringify([kind, date, title.normalize("NFKC").trim().toLowerCase(), amount]);
}

function expenseDate(value: string) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time + 9 * 3600000).toISOString().slice(0, 10) : "";
}

async function findExistingKeys(
    identity: unknown, groupId: string, issuer: string, tables: Tables, records: string[][],
) {
    const candidates = new Set<string>();
    const requested = new Set(records.filter((row) => !row[9] && isDate(row[2] ?? ""))
        .map((row) => comparisonKey(row[1], row[2], restore(row[3] ?? ""), Number(row[4]))));
    if (!requested.size) return candidates;
    const add = (key: string) => { if (requested.has(key)) candidates.add(key); };
    let pages = 0;
    const checkPages = () => {
        if (++pages > 50) throw new Error("既存明細の照合が上限を超えました。");
    };
    if (records.some((row) => row[1] === "expense" && !row[9])) {
        let nextId: string | undefined;
        do {
            checkPages();
            const page = await listGroupExpenses(identity, { groupId, nextId }, issuer, tables);
            for (const item of page.items) add(comparisonKey("expense", expenseDate(item.transactionDate), item.title, item.amount));
            nextId = page.nextId;
        } while (nextId);
    }
    const months = new Set(records.filter((row) => row[1] === "income" && !row[9] && isDate(row[2] ?? ""))
        .map((row) => row[2].slice(0, 7)));
    for (const month of months) {
        let cursor: string | undefined;
        do {
            checkPages();
            const page = await handleIncome({ fieldName: "listGroupIncome", identity,
                arguments: { groupId, month, cursor } }, issuer, tables);
            if (!("items" in page)) throw new Error("収入一覧を取得できませんでした。");
            for (const item of page.items) {
                if (item.groupId === groupId) add(comparisonKey("income", item.receivedOn, item.title, item.amount));
            }
            cursor = page.nextCursor;
        } while (cursor);
    }
    return candidates;
}

export async function handleTransactionCsv(event: TransactionCsvEvent, issuer: string, tables: Tables) {
    const { identity, arguments: { groupId } } = event;
    const reader = createAuthorizationReader(tables.membership, tables.group);
    const authorize = async () => {
        const membership = await requireActiveHouseholdMembership(identity, groupId, issuer, reader);
        if (membership.role !== "OWNER" && membership.role !== "ADMIN") throw new Error("Unauthorized.");
        return membership;
    };
    await authorize();

    const readCategories = async () => {
        const items: Category[] = [];
        let nextId: string | undefined;
        do {
            const page = await listGroupCategories({ fieldName: "listGroupCategories", identity,
                arguments: { groupId, nextId } }, issuer, tables);
            items.push(...page.items);
            nextId = page.nextId;
        } while (nextId);
        return items;
    };
    if (event.fieldName === "exportGroupTransactionCsv") {
        const { kind, month, cursor } = event.arguments;
        if (!isDate(month + "-01") || (kind !== "expense" && kind !== "income")) {
            throw new Error("種別と対象月を確認してください。");
        }
        let rows: string[][];
        let nextCursor: string | undefined;
        if (kind === "income") {
            const page = await handleIncome({ fieldName: "listGroupIncome", identity,
                arguments: { groupId, month, cursor } }, issuer, tables);
            if (!("items" in page)) throw new Error("収入一覧を取得できませんでした。");
            rows = page.items.filter((item) => item.groupId === groupId && item.receivedOn.startsWith(month + "-"))
                .map((item) => ["1", kind, item.receivedOn, protect(item.title), String(item.amount), "", "",
                    incomeCategories[item.category], "", item.incomeId, ""]);
            nextCursor = page.nextCursor;
        } else {
            const names = new Map((await readCategories()).map((item) => [
                item.id, item.name + (item.archived ? archivedSuffix : ""),
            ]));
            const page = await listGroupExpenses(identity, { groupId, nextId: cursor }, issuer, tables);
            rows = page.items.flatMap((item) => {
                const date = expenseDate(item.transactionDate);
                if (!date) throw new Error("利用日を確認できない支出があります。");
                if (!date.startsWith(month + "-")) return [];
                return [["1", kind, date, protect(item.title), String(item.amount), protect(item.storeName ?? ""),
                    protect(item.paymentMethod), protect(names.get(item.categoryId) ?? uncategorized),
                    protect(item.description ?? ""), item.id, item.approvalState]];
            });
            nextCursor = page.nextId;
        }
        await authorize();
        return { csv: writeCsv(rows), nextCursor, rowCount: rows.length };
    }

    const records = readCsv(event.arguments.csv);
    const fingerprint = digest(records);
    let selected: Set<number> | undefined;
    if (event.fieldName === "importGroupTransactionCsv") {
        const { rows, expectedFingerprint } = event.arguments;
        selected = new Set(rows);
        if (expectedFingerprint !== fingerprint || !rows.length || rows.length > 25 || selected.size !== rows.length ||
            rows.some((row) => !Number.isInteger(row) || row < 1 || row > records.length)) {
            throw new Error("CSVを再確認し、1〜25明細を選択してください。");
        }
    }
    const categories = records.some((row) => row[1] === "expense") ? await readCategories() : [];
    const results: { row: number; status: Status; message?: string; kind?: string; title?: string; date?: string; amount?: number }[] = [];
    const previewKeys = new Map<number, string>();
    const seen = new Map<string, number>();
    for (const [index, cells] of records.entries()) {
        const row = index + 1;
        if (selected && !selected.has(row)) continue;
        const [version, kind, date, rawTitle = "", rawAmount, rawStore = "", rawPayment = "", rawCategory = "",
            rawDescription = "", sourceId] = cells;
        const title = restore(rawTitle).trim();
        const amount = Number(rawAmount);
        const storeName = restore(rawStore).trim();
        const paymentMethod = restore(rawPayment).trim();
        const category = restore(rawCategory).trim();
        const description = restore(rawDescription);
        const result = (status: Status, message?: string) => results.push({ row, status, message,
            kind, title, date: isDate(date) ? date : undefined, amount: Number.isSafeInteger(amount) ? amount : undefined });

        if (cells.length !== columns.length || version !== "1" || (kind !== "expense" && kind !== "income")) {
            result("INVALID", "列数・形式バージョン・種別を確認してください。");
            continue;
        }
        if (!isDate(date) || !/^\d+$/.test(rawAmount) || !Number.isSafeInteger(amount) || amount < 1 ||
            !title || title.length > 120 || storeName.length > 120 || paymentMethod.length > 40 || description.length > 2000 ||
            (sourceId && !/^[A-Za-z0-9_-]{1,128}$/.test(sourceId))) {
            result("INVALID", "日付・金額・件名・文字数・元明細IDを確認してください。");
            continue;
        }
        const marker = "csv:v1:" + digest([groupId, fingerprint, row]);
        if (await get(tables.registration, { id: marker })) {
            result("ALREADY_IMPORTED");
            continue;
        }
        if (sourceId) {
            const existing = kind === "expense" ? await get(tables.transaction, { id: sourceId })
                : await get(tables.income, { groupId, incomeId: sourceId });
            if (existing?.groupId === groupId && (kind === "income" || existing.type === "expense")) {
                result("ALREADY_IMPORTED");
            } else {
                result("INVALID", "元明細IDを選択中のグループで確認できません。");
            }
            continue;
        }
        const matching = categories.filter((item) => item.name === category);
        const categoryId = kind === "income"
            ? (Object.keys(incomeCategories) as (keyof typeof incomeCategories)[])
                .find((key) => key === category || incomeCategories[key] === category)
            : category === uncategorized ? "default"
                : matching.length === 1 && !matching[0].archived ? matching[0].id : undefined;
        if (!categoryId || (kind === "expense" && (!storeName || !paymentMethod)) ||
            (kind === "income" && (storeName || paymentMethod || description))) {
            result("INVALID", "カテゴリ、店舗名、支払方法、メモを種別に合わせて確認してください。");
            continue;
        }
        if (!selected) {
            const key = comparisonKey(kind, date, title, amount);
            previewKeys.set(row, key);
            seen.set(key, (seen.get(key) ?? 0) + 1);
            result("READY");
            continue;
        }
        const membership = await authorize();
        try {
            await register({ kind, date, title, amount, categoryId, storeName, paymentMethod, description }, membership, marker, tables);
            result("IMPORTED");
        } catch {
            // The row marker also resolves a completed write whose response was lost.
            if (await get(tables.registration, { id: marker })) result("ALREADY_IMPORTED");
            else result("RETRY", "保存を確認できませんでした。同じCSVで再試行してください。");
        }
    }
    if (previewKeys.size) {
        const existing = await findExistingKeys(identity, groupId, issuer, tables,
            [...previewKeys.keys()].map((row) => records[row - 1]));
        for (const result of results) {
            const key = previewKeys.get(result.row);
            if (!key) continue;
            const inFile = (seen.get(key) ?? 0) > 1;
            if (!inFile && !existing.has(key)) continue;
            result.status = "POSSIBLE_DUPLICATE";
            result.message = existing.has(key)
                ? "同じ日付・件名・金額の明細がグループにあります。"
                : "CSV内に同じ日付・件名・金額の行があります。";
        }
    }
    await authorize();
    return { fingerprint, rows: results };
}

async function get(table: string, key: Record<string, string>) {
    return (await dynamo.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))).Item;
}

async function register(
    detail: Detail, membership: { groupId: string; userId: string; role: string }, marker: string, tables: Tables,
) {
    const { groupId, userId } = membership;
    const { kind, date, title, amount, categoryId, storeName, paymentMethod, description } = detail;
    const id = randomUUID();
    const timestamp = new Date().toISOString();
    const common = { groupId, createdByUserId: userId, createdAt: timestamp, updatedAt: timestamp };
    const incomeDetails = { title, amount, receivedOn: date, category: categoryId };
    const item = kind === "expense"
        ? { ...common, id, __typename: "Transaction", type: "expense", userId, categoryId,
            ...normalizeExpenseDetails({ title, amount, storeName, paymentMethod, description,
                transactionDate: date + "T00:00:00+09:00" }) }
        : { ...common, ...incomeDetails, incomeId: id, __typename: "Income", updatedByUserId: userId, version: 1,
            dateIncomeKey: date + "#" + id, createFingerprint: digest(incomeDetails) };
    await dynamo.send(new TransactWriteCommand({ TransactItems: [
        ...activeMembershipConditions(tables, membership),
        ...(kind === "expense" ? activeCategoryConditions(tables.category, groupId, [categoryId]) : []),
        { Put: { TableName: kind === "expense" ? tables.transaction : tables.income, Item: item,
            ConditionExpression: kind === "expense" ? "attribute_not_exists(id)" : "attribute_not_exists(incomeId)" } },
        { Put: { TableName: tables.registration, Item: { id: marker, groupId, recordId: id, kind, createdAt: timestamp },
            ConditionExpression: "attribute_not_exists(id)" } },
    ] }));
}
