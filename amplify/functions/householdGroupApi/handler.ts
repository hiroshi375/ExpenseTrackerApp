import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { createHouseholdGroup } from "./createHouseholdGroup";
import { createGroupExpense } from "./createGroupExpense";
import { updateGroupExpense } from "./updateGroupExpense";
import { createGroupExpenseSplit } from "./createGroupExpenseSplit";

import { listGroupExpenses } from "./listGroupExpenses";
import { renameHouseholdGroup } from "./renameHouseholdGroup";
import { getGroupExpense } from "./getGroupExpense";
import { reviewGroupExpense } from "./reviewGroupExpense";

import { getReceiptUrl, prepareReceiptUpload, recognizeReceipt } from "./receiptAccess";

type RecognizeEvent = Parameters<Schema["recognizeReceipt"]["functionHandler"]>[0];
type ReceiptUrlEvent = Parameters<Schema["getReceiptUrl"]["functionHandler"]>[0];
type ReceiptUploadEvent = Parameters<Schema["prepareReceiptUpload"]["functionHandler"]>[0];
type GetExpenseEvent = Parameters<Schema["getGroupExpense"]["functionHandler"]>[0];
type ReviewExpenseEvent = Parameters<Schema["reviewGroupExpense"]["functionHandler"]>[0];

type ListExpenseEvent = Parameters<Schema["listGroupExpenses"]["functionHandler"]>[0];
type RenameGroupEvent = Parameters<Schema["renameHouseholdGroup"]["functionHandler"]>[0];
type AccessEvent = Parameters<Schema["checkHouseholdGroupAccess"]["functionHandler"]>[0];
type CreateEvent = Parameters<Schema["createHouseholdGroupWithOwner"]["functionHandler"]>[0];
type CreateExpenseEvent = Parameters<Schema["createGroupExpense"]["functionHandler"]>[0];
type UpdateExpenseEvent = Parameters<Schema["updateGroupExpense"]["functionHandler"]>[0];
type SplitExpenseEvent = Parameters<Schema["createGroupExpenseSplit"]["functionHandler"]>[0];
type ResolverEvent =
    | (Pick<RecognizeEvent, "identity" | "arguments"> & { fieldName: "recognizeReceipt" })
    | (Pick<ReceiptUrlEvent, "identity" | "arguments"> & { fieldName: "getReceiptUrl" })
    | (Pick<ReceiptUploadEvent, "identity" | "arguments"> & { fieldName: "prepareReceiptUpload" })
    | (Pick<GetExpenseEvent, "identity" | "arguments"> & { fieldName: "getGroupExpense" })
    | (Pick<ReviewExpenseEvent, "identity" | "arguments"> & { fieldName: "reviewGroupExpense" })
    | (Pick<ListExpenseEvent, "identity" | "arguments"> & { fieldName: "listGroupExpenses" })
    | (Pick<RenameGroupEvent, "identity" | "arguments"> & { fieldName: "renameHouseholdGroup" })
    | (Pick<AccessEvent, "identity" | "arguments"> & { fieldName: "checkHouseholdGroupAccess" })
    | (Pick<CreateEvent, "identity" | "arguments"> & { fieldName: "createHouseholdGroupWithOwner" })
    | (Pick<CreateExpenseEvent, "identity" | "arguments"> & { fieldName: "createGroupExpense" })
    | (Pick<UpdateExpenseEvent, "identity" | "arguments"> & { fieldName: "updateGroupExpense" })
    | (Pick<SplitExpenseEvent, "identity" | "arguments"> & { fieldName: "createGroupExpenseSplit" });

export const handler = async (event: ResolverEvent) => {
    const { COGNITO_ISSUER, GROUP_MEMBER_TABLE_NAME, HOUSEHOLD_GROUP_TABLE_NAME } =
        process.env;
    if (!COGNITO_ISSUER || !GROUP_MEMBER_TABLE_NAME || !HOUSEHOLD_GROUP_TABLE_NAME) {
        throw new Error("Household group authorization is not configured.");
    }

    if (event.fieldName === "renameHouseholdGroup") {
        return renameHouseholdGroup(event.identity, event.arguments, COGNITO_ISSUER, {
            membership: GROUP_MEMBER_TABLE_NAME,
            group: HOUSEHOLD_GROUP_TABLE_NAME,
        });
    }

    if (event.fieldName === "createHouseholdGroupWithOwner") {
        return createHouseholdGroup(
            event.identity,
            event.arguments,
            COGNITO_ISSUER,
            GROUP_MEMBER_TABLE_NAME,
            HOUSEHOLD_GROUP_TABLE_NAME,
        );
    }

    if (
        event.fieldName === "recognizeReceipt" ||
        event.fieldName === "getReceiptUrl" ||
        event.fieldName === "prepareReceiptUpload" ||
        event.fieldName === "getGroupExpense" ||
        event.fieldName === "reviewGroupExpense" ||
        event.fieldName === "listGroupExpenses" ||
        event.fieldName === "createGroupExpense" ||
        event.fieldName === "updateGroupExpense" ||
        event.fieldName === "createGroupExpenseSplit"
    ) {
        const transaction = process.env.TRANSACTION_TABLE_NAME;
        if (!transaction) {
            throw new Error("Transaction storage is not configured.");
        }
        const tables = {
            membership: GROUP_MEMBER_TABLE_NAME,
            group: HOUSEHOLD_GROUP_TABLE_NAME,
            transaction,
        };
        if (event.fieldName === "recognizeReceipt") {
            return recognizeReceipt(event.identity, event.arguments, COGNITO_ISSUER, tables);
        }
        if (event.fieldName === "getReceiptUrl") {
            return getReceiptUrl(event.identity, event.arguments.expenseId, COGNITO_ISSUER, tables);
        }
        if (event.fieldName === "prepareReceiptUpload") {
            return prepareReceiptUpload(event.identity, event.arguments, COGNITO_ISSUER, tables);
        }
        if (event.fieldName === "getGroupExpense") {
            return getGroupExpense(event.identity, event.arguments, COGNITO_ISSUER, tables);
        }
        if (event.fieldName === "reviewGroupExpense") {
            return reviewGroupExpense(event.identity, event.arguments, COGNITO_ISSUER, tables);
        }
        if (event.fieldName === "listGroupExpenses") {
            return listGroupExpenses(event.identity, event.arguments, COGNITO_ISSUER, tables);
        }
        if (event.fieldName === "createGroupExpense") {
            return createGroupExpense(event.identity, event.arguments, COGNITO_ISSUER, tables);
        }
        if (event.fieldName === "updateGroupExpense") {
            return updateGroupExpense(event.identity, event.arguments, COGNITO_ISSUER, tables);
        }
        return createGroupExpenseSplit(event.identity, event.arguments, COGNITO_ISSUER, tables);
    }

    if (event.fieldName !== "checkHouseholdGroupAccess") {
        throw new Error("Unsupported household group operation.");
    }

    const { groupId, role } = await requireActiveHouseholdMembership(
        event.identity,
        event.arguments.groupId,
        COGNITO_ISSUER,
        createAuthorizationReader(GROUP_MEMBER_TABLE_NAME, HOUSEHOLD_GROUP_TABLE_NAME),
    );
    return { groupId, role };
};
