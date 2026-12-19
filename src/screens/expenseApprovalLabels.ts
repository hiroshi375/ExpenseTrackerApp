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

const approvalColors = {
    approved: { light: "#00C38E", dark: "#00C38E" },
    pending: { light: "#825000", dark: "#F5CB80" },
    rejected: { light: "#9C2639", dark: "#FFB0BC" },
    superseded: { light: "#65419A", dark: "#D7B8FF" },
};

export function getExpenseApprovalColor(state: ApprovalState | null | undefined, dark: boolean, neutral: string) {
    const scheme = dark ? "dark" : "light";
    switch (state) {
        case "APPROVED":
        case "LEGACY_APPROVED":
            return approvalColors.approved[scheme];
        case "PENDING":
        case "LEGACY_PENDING":
            return approvalColors.pending[scheme];
        case "REJECTED":
        case "LEGACY_REJECTED":
            return approvalColors.rejected[scheme];
        case "SUPERSEDED":
            return approvalColors.superseded[scheme];
        default:
            return neutral;
    }
}
