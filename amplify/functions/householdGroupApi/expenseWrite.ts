import type { TransactWriteCommandInput } from "@aws-sdk/lib-dynamodb";
import type { Schema } from "../../data/resource";

type ExpenseDetails = Omit<Schema["createGroupExpense"]["args"], "groupId">;

export function normalizeExpenseDetails(input: ExpenseDetails, allowEmptyStoreName = false) {
    const title = input.title.trim();
    const storeName = input.storeName.trim();
    const paymentMethod = input.paymentMethod.trim();
    const transactionDate = new Date(input.transactionDate);
    if (
        !title || (!storeName && !allowEmptyStoreName) || !paymentMethod || !Number.isFinite(input.amount) ||
        !Number.isFinite(transactionDate.getTime())
    ) {
        throw new Error("Invalid expense details.");
    }

    const receiptImage = input.receiptImage?.trim();
    return {
        title,
        amount: input.amount,
        paymentMethod,
        transactionDate: transactionDate.toISOString(),
        storeName,
        ...(input.description != null && { description: input.description }),
        ...(receiptImage && { receiptImage }),
    };
}

export function activeMembershipConditions(
    tables: { membership: string; group: string },
    membership: { groupId: string; userId: string; role: string },
): NonNullable<TransactWriteCommandInput["TransactItems"]> {
    const { groupId, userId, role } = membership;
    return [
        {
            ConditionCheck: {
                TableName: tables.membership,
                Key: { groupId, userId },
                ConditionExpression: "#status = :active AND #role = :role",
                ExpressionAttributeNames: { "#status": "status", "#role": "role" },
                ExpressionAttributeValues: { ":active": "ACTIVE", ":role": role },
            },
        },
        {
            ConditionCheck: {
                TableName: tables.group,
                Key: { groupId },
                ConditionExpression: "#status = :active",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: { ":active": "ACTIVE" },
            },
        },
    ];
}

export function canDeleteExpense(
    expense: { createdByUserId?: unknown; approvalStatus?: unknown },
    userId: string,
    role: string,
) {
    const { approvalStatus } = expense;
    return role === "OWNER" || (expense.createdByUserId === userId &&
        (approvalStatus == null || approvalStatus === "" || approvalStatus === "pending" || approvalStatus === "rejected"));
}
