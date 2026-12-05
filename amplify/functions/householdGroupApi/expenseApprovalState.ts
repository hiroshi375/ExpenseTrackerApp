import { BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";
import { dynamo } from "./dynamo";

type ApprovalState = Schema["GroupExpenseApprovalState"]["type"];
type Expense = {
    id: string;
    groupId: string;
    approvalStatus?: unknown;
    activeApprovalRequestId?: string;
    latestApprovalRequestId?: string;
};

export async function readExpenseApprovalStates(expenses: Expense[], requestTable: string) {
    const keys = [...new Set(expenses.flatMap((expense) =>
        !expense.activeApprovalRequestId && expense.latestApprovalRequestId
            ? [expense.latestApprovalRequestId] : [],
    ))].map((requestId) => ({ requestId }));

    const requests = new Map();
    if (keys.length) {
        const result = await dynamo.send(new BatchGetCommand({
            RequestItems: {
                [requestTable]: {
                    Keys: keys,
                    ConsistentRead: true,
                    ProjectionExpression: "requestId, transactionId, groupId, #status",
                    ExpressionAttributeNames: { "#status": "status" },
                },
            },
        }));
        if (result.UnprocessedKeys?.[requestTable]?.Keys?.length) {
            throw new Error("Approval state is temporarily unavailable. Retry the query.");
        }
        for (const request of result.Responses?.[requestTable] ?? []) {
            requests.set(request.requestId, request);
        }
    }

    return expenses.map((expense): ApprovalState => {
        if (expense.activeApprovalRequestId) return "PENDING";
        if (expense.latestApprovalRequestId) {
            const request = requests.get(expense.latestApprovalRequestId);
            if (request?.transactionId === expense.id && request?.groupId === expense.groupId &&
                (request.status === "APPROVED" || request.status === "REJECTED" || request.status === "SUPERSEDED")) {
                return request.status;
            }
            return "UNKNOWN";
        }

        switch (expense.approvalStatus) {
            case "approved": return "LEGACY_APPROVED";
            case "rejected": return "LEGACY_REJECTED";
            case "pending": return "LEGACY_PENDING";
            case "":
            case null:
            case undefined: return "UNSUBMITTED";
            default: return "UNKNOWN";
        }
    });
}
