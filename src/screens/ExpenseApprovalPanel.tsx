import { useFocusEffect } from "@react-navigation/native";
import { generateClient } from "aws-amplify/data";
import { useCallback, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { ActivityIndicator, Button, Card, Text } from "react-native-paper";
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

export default function ExpenseApprovalPanel({
    transactionId, initialState,
}: { transactionId: string; initialState: Page["approvalState"] }) {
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
                setPage(null);
                setFailed(true);
            }
        }
    }, [transactionId]);

    useFocusEffect(useCallback(() => {
        void load();
        return () => { generation.current += 1; };
    }, [load]));

    const act = async (action: "submit" | "approved" | "rejected") => {
        if (!page || inFlight.current) return;
        const submitVersion = page.submitVersion;
        const requestId = page.reviewRequestId;
        if (action === "submit" ? !submitVersion : !requestId) return;

        const current = generation.current;
        inFlight.current = true;
        setBusy(true);
        try {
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
            if (generation.current === current) Alert.alert("承認申請", message);
        } catch {
            if (generation.current === current) {
                Alert.alert("操作を完了できませんでした", "支出や所属が変更された可能性があります。表示を更新します。");
            }
        } finally {
            if (generation.current === current) await load();
            inFlight.current = false;
            setBusy(false);
        }
    };

    const pending = page?.items.find((item) => item.requestId === page.reviewRequestId);
    const canLoadMore = page?.nextRequestedAt && page.nextRequestId;
    return (
        <Card style={{ marginTop: 16 }}>
            <Card.Content style={{ gap: 8 }}>
                <Text variant="titleMedium">承認申請・履歴</Text>
                <Text>支出の承認状態：{formatExpenseApprovalState(page?.approvalState ?? initialState)}</Text>
                {failed ? (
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
                        {page.submitVersion && (
                            <Button mode="contained" disabled={busy} onPress={() => void act("submit")}>
                                {page.approvalState === "LEGACY_PENDING"
                                    ? "新方式で申請"
                                    : page.items.length || page.approvalState === "LEGACY_REJECTED"
                                        ? "保存済みの内容で再申請" : "保存済みの内容で申請"}
                            </Button>
                        )}
                        {page.reviewRequestId && (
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
                            <View key={item.requestId} style={{ gap: 4, marginTop: 8 }}>
                                <Text variant="titleSmall">
                                    {labels[item.status]} · {item.requestedTitle} · {item.requestedAmount.toLocaleString("ja-JP")}円
                                </Text>
                                {item.events.map((event) => (
                                    <Text key={event.eventKey}>
                                        {new Date(event.occurredAt).toLocaleString("ja-JP")} · {labels[event.action]}（{event.actorRole}）
                                    </Text>
                                ))}
                            </View>
                        ))}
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
