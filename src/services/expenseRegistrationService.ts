import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { randomUUID } from "expo-crypto";
import { Alert } from "react-native";
import type { Schema } from "../../amplify/data/resource";
import { listGroupExpenseItems } from "./groupExpenseListService";

type Draft = {
    groupId: string;
    receiptImage?: string | null;
    storeName?: string | null;
    transactionDate: string;
};
type Expense = Schema["GroupExpenseListItem"]["type"];

const client = generateClient<Schema>({ authMode: "userPool" });
const yen = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY" });
const jstOffset = 9 * 60 * 60 * 1000;

function dateInJapan(value: string) {
    const date = new Date(Date.parse(value) + jstOffset);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : "";
}

function normalizeStore(value?: string | null) {
    return (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function findSimilarExpenses(items: readonly Expense[], input: Draft, total: number) {
    const store = normalizeStore(input.storeName);
    const date = dateInJapan(input.transactionDate);
    if (!store || !date || !Number.isFinite(total) || total === 0) return [];
    const purchases = new Map<string, { id: string; title: string; amount: number }>();
    for (const item of items) {
        if (normalizeStore(item.storeName) !== store || dateInJapan(item.transactionDate) !== date) continue;
        const key = item.receiptImage ? `receipt:${item.receiptImage}` : `expense:${item.id}`;
        const existing = purchases.get(key);
        if (existing) existing.amount += item.amount;
        else purchases.set(key, { id: item.id, title: item.title, amount: item.amount });
    }
    return Array.from(purchases.values()).filter((purchase) => Math.abs(purchase.amount - total) < 0.000001);
}

async function findExistingReceipt(input: Draft) {
    if (!input.receiptImage) return undefined;
    const { data, errors } = await client.queries.findRegisteredReceipt({
        groupId: input.groupId, receiptImage: input.receiptImage,
    });
    if (errors?.length) throw new Error("レシートの照合に失敗しました。もう一度お試しください。");
    return data ?? undefined;
}

function showRegisteredReceipt(id: string | null | undefined, openExpense: (id: string) => void) {
    if (!id) {
        Alert.alert("登録済みのレシート", "この画像はすでに登録されています。経費リストを確認してください。");
        return;
    }
    Alert.alert("登録済みのレシート", "同じ画像が登録されています。既存の明細を開けます。", [
        { text: "閉じる", style: "cancel" },
        { text: "登録済み明細を開く", onPress: () => openExpense(id) },
    ]);
}

function confirmDifferentPurchase(candidates: ReturnType<typeof findSimilarExpenses>, openExpense: (id: string) => void) {
    if (!candidates.length) return Promise.resolve(true);
    const first = candidates[0];
    const summary = candidates.slice(0, 3).map((item) => `${item.title}　${yen.format(item.amount)}`).join("\n");
    return new Promise<boolean>((resolve) => Alert.alert(
        "同じ日の似た支出があります",
        `${summary}${candidates.length > 3 ? `\nほか ${candidates.length - 3}件` : ""}\n別の取引であることを確認してから登録してください。`,
        [
            { text: "キャンセル", style: "cancel", onPress: () => resolve(false) },
            { text: "先頭の明細を確認", onPress: () => { resolve(false); openExpense(first.id); } },
            { text: "別取引として登録", onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
    ));
}

export type ExpenseRegistrationAttempt = { draftKey: string; requestId: string };

export async function registerExpenseWithDuplicateCheck<T>(
    attempt: { current: ExpenseRegistrationAttempt | null },
    input: Draft,
    total: number,
    openExpense: (id: string) => void,
    save: (requestId: string) => Promise<{ data?: T | null; errors?: readonly { message: string }[] }>,
): Promise<T | undefined> {
    const { userId } = await getCurrentUser();
    const draftKey = JSON.stringify([userId, input]);
    const ensureSameUser = async () => {
        if ((await getCurrentUser()).userId !== userId) throw new Error("利用者が切り替わりました。");
    };
    if (attempt.current?.draftKey !== draftKey) {
        const existing = await findExistingReceipt(input);
        await ensureSameUser();
        if (existing?.matched) {
            showRegisteredReceipt(existing.expenseId, openExpense);
            return;
        }
        const items = await listGroupExpenseItems(input.groupId);
        await ensureSameUser();
        if (!await confirmDifferentPurchase(findSimilarExpenses(items, input, total), openExpense)) return;
        attempt.current = { draftKey, requestId: randomUUID() };
    }

    // On a retry, recover the original outcome before looking for a new duplicate.
    await ensureSameUser();
    const { data, errors } = await save(attempt.current.requestId);
    await ensureSameUser();
    if (errors?.some(({ message }) => message === "DUPLICATE_RECEIPT")) {
        const existing = await findExistingReceipt(input);
        await ensureSameUser();
        showRegisteredReceipt(existing?.expenseId, openExpense);
        return;
    }
    if (errors?.length || data == null) {
        throw new Error(errors?.[0]?.message ?? "登録結果を確認できませんでした。同じ内容で再試行してください。");
    }
    return data;
}
