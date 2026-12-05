import type { Schema } from "../../amplify/data/resource";

type ApprovalState = Schema["GroupExpenseApprovalState"]["type"];

const labels: Record<ApprovalState, string> = {
    UNSUBMITTED: "未申請",
    PENDING: "承認待ち",
    APPROVED: "承認済み",
    REJECTED: "却下済み",
    SUPERSEDED: "再申請が必要",
    LEGACY_PENDING: "承認待ち（旧方式）",
    LEGACY_APPROVED: "承認済み（旧方式）",
    LEGACY_REJECTED: "却下済み（旧方式）",
    UNKNOWN: "承認状態を確認できません",
};

export function formatExpenseApprovalState(state: ApprovalState | null | undefined) {
    return labels[state ?? "UNKNOWN"];
}
