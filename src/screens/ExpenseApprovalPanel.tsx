import { useFocusEffect } from "@react-navigation/native";
import { generateClient } from "aws-amplify/data";
import { useCallback, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { ActivityIndicator, Button, Card, Text, useTheme } from "react-native-paper";
import type { Schema } from "../../amplify/data/resource";

import { formatExpenseApprovalState } from "./expenseApprovalLabels";

const client = generateClient<Schema>();
const options = { authMode: "userPool" } as const;
const labels = {
    PENDING: "承認待ち",
    SUBMITTED: "申請",
    APPROVED: "承認",
    REJECTED: "却下",
    CANCELLED: "取消",
    SUPERSEDED: "支出の変更により申請終了",
};
type Page = Schema["GroupExpenseApprovalPage"]["type"];
type ApprovalAction = "submit" | "approved" | "rejected";
const formatAmount = (amount: number) => amount.toLocaleString("ja-JP") + "円";

function confirmApproval(label: string, title: string, amount: number, action: ApprovalAction) {
    const source = action === "submit" ? "保存済みの支出" : "申請時の支出";
    return new Promise<boolean>((resolve) => {
        Alert.alert(`${label}の確認`, `${source}
件名：${title}
金額：${formatAmount(amount)}
この内容で${label}しますか？`, [
            { text: "戻る", style: "cancel", onPress: () => resolve(false) },
            { text: label, style: action === "rejected" ? "destructive" : "default", onPress: () => resolve(true) },
        ], { cancelable: true, onDismiss: () => resolve(false) });
    });
}

export default function ExpenseApprovalPanel({
    transactionId, initialState,
}: { transactionId: string; initialState: Page["approvalState"] }) {
    const { colors } = useTheme();
    const [notice, setNotice] = useState<string>();
    const [page, setPage] = useState<Page | null>(null);
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const generation = useRef(0);

    const load = useCallback(async (cursor?: { beforeRequestedAt: string; beforeRequestId: string }) => {
        const current = ++generation.current;
        setFailed(false);
        if (!cursor) setPage(null);
        try {
            const { data, errors } = await client.queries.listGroupExpenseApprovals(
                { transactionId, ...cursor }, options,
            );
            if (!data || errors?.length) throw new Error("Could not load approvals.");
            if (generation.current !== current) return;
            setPage((previous) => {
                if (!cursor || !previous) return data;
                const ids = new Set(previous.items.map((item) => item.requestId));
                return { ...data, items: [...previous.items, ...data.items.filter((item) => !ids.has(item.requestId))] };
            });
        } catch {
            if (generation.current === current) {
                if (!cursor) setPage(null);
                setFailed(true);
            }
        }
    }, [transactionId]);

    useFocusEffect(useCallback(() => {
        setNotice(undefined);
        void load();
        return () => { generation.current += 1; };
    }, [load]));

    const pending = page?.items.find((item) => item.requestId === page.reviewRequestId && item.status === "PENDING");
    const submitLabel = page?.approvalState === "LEGACY_PENDING" ? "新方式で申請"
        : page?.items.length || page?.approvalState === "LEGACY_REJECTED" ? "再申請" : "申請";
    const act = async (action: ApprovalAction) => {
        if (!page || page.approvalReadOnly || inFlight.current) return;
        const submitVersion = page.submitVersion;
        const requestId = page.reviewRequestId;
        const title = action === "submit" ? page.submitTitle : pending?.requestedTitle;
        const amount = action === "submit" ? page.submitAmount : pending?.requestedAmount;
        if (typeof title !== "string" || typeof amount !== "number" ||
            (action === "submit" ? !submitVersion : !requestId)) return;

        const current = generation.current;
        const label = action === "submit" ? submitLabel : action === "approved" ? "承認" : "却下";
        inFlight.current = true;
        setBusy(true);
        let sent = false;
        try {
            if (!await confirmApproval(label, title, amount, action) || generation.current !== current) return;
            setNotice(undefined);
            sent = true;
            let message: string;
            if (action === "submit" && submitVersion) {
                const { data, errors } = await client.mutations.submitGroupExpenseApproval(
                    { transactionId, expectedUpdatedAt: submitVersion }, options,
                );
                if (!data || errors?.length) throw new Error("Could not submit approval.");
                message = "保存済みの内容で申請しました。";
            } else if (action !== "submit" && requestId) {
                const { data, errors } = await client.mutations.decideGroupExpenseApproval(
                    { requestId, decision: action }, options,
                );
                if (!data || errors?.length) throw new Error("Could not decide approval.");
                message = data === "SUPERSEDED"
                    ? "申請後に支出が変更されたため、判定せずに申請を終了しました。最新版を再申請できます。"
                    : data === "APPROVED" ? "承認しました。" : "却下しました。";
            } else {
                return;
            }
            if (generation.current === current) setNotice(message);
        } catch {
            if (generation.current === current) {
                setNotice("操作結果を確認できませんでした。別の端末で判定されたか、支出・権限が変更された可能性があります。最新の状態と履歴を確認してください。");
            }
        } finally {
            if (sent && generation.current === current) await load();
            inFlight.current = false;
            setBusy(false);
        }
    };

    const canLoadMore = page?.nextRequestedAt && page.nextRequestId;
    return (
        <Card style={{ marginTop: 16 }}>
            <Card.Content style={{ gap: 8 }}>
                <Text variant="titleMedium">承認申請・履歴</Text>
                <Text>支出の承認状態：{formatExpenseApprovalState(page?.approvalState ?? initialState)}</Text>
                {notice && <Text accessibilityLiveRegion="polite">{notice}</Text>}
                {failed && !page ? (
                    <>
                        <Text>承認情報を取得できませんでした。</Text>
                        <Button onPress={() => void load()}>再読み込み</Button>
                    </>
                ) : !page ? <ActivityIndicator accessibilityLabel="承認情報を読み込み中" /> : (
                    <>
                        {page.approvalReadOnly ? (
                            <Text>現在は閲覧のみ可能です。申請と判定は一時停止中です。</Text>
                        ) : page.approvalState === "LEGACY_PENDING" && (
                            <Text>{page.submitVersion
                                ? "旧方式の承認待ちを、新方式で申請できます。"
                                : "新方式への引き継ぎは、有効な所属を持つ支出の作成者が行います。"}</Text>
                        )}
                        {!page.approvalReadOnly && page.submitVersion && typeof page.submitTitle === "string" && typeof page.submitAmount === "number" && (
                            <Button mode="contained" disabled={busy} onPress={() => void act("submit")}>
                                {page.approvalState === "LEGACY_PENDING"
                                    ? "新方式で申請"
                                    : `保存済みの内容で${submitLabel}`}
                            </Button>
                        )}
                        {!page.approvalReadOnly && page.reviewRequestId && (
                            <View style={{ gap: 8 }}>
                                {pending ? (
                                    <>
                                        <Text>申請内容：{pending.requestedTitle} · {pending.requestedAmount.toLocaleString("ja-JP")}円</Text>
                                        <View style={{ flexDirection: "row", gap: 8 }}>
                                            <Button mode="contained" disabled={busy} onPress={() => void act("approved")}>承認</Button>
                                            <Button mode="outlined" disabled={busy} onPress={() => void act("rejected")}>却下</Button>
                                        </View>
                                    </>
                                ) : (
                                    <Button disabled={busy} onPress={() => void load()}>最新の申請内容を読み込む</Button>
                                )}
                            </View>
                        )}
                        {!page.items.length && <Text>表示できる申請履歴はありません。</Text>}
                        {page.items.map((item) => (
                            <View key={item.requestId} style={{ gap: 4, marginTop: 8, paddingTop: 8,
                                borderTopWidth: 1, borderTopColor: colors.outlineVariant }}>
                                <Text variant="titleSmall">{labels[item.status]}</Text>
                                <Text>申請日時：{new Date(item.requestedAt).toLocaleString("ja-JP")}</Text>
                                <Text>{item.requestedTitle}　{formatAmount(item.requestedAmount)}</Text>
                                {item.events.map((event) => (
                                    <Text key={event.eventKey}>
                                        {new Date(event.occurredAt).toLocaleString("ja-JP")} · {labels[event.action]}（{event.actorRole}）
                                    </Text>
                                ))}
                            </View>
                        ))}
                        {failed && <Text>以前の履歴を取得できませんでした。</Text>}
                        {canLoadMore && (
                            <Button disabled={busy} onPress={() => {
                                if (page.nextRequestedAt && page.nextRequestId) {
                                    void load({ beforeRequestedAt: page.nextRequestedAt, beforeRequestId: page.nextRequestId });
                                }
                            }}>以前の履歴を表示</Button>
                        )}
                    </>
                )}
            </Card.Content>
        </Card>
    );
}
