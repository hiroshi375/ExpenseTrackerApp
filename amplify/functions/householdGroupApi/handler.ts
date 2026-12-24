import { handleRecurringExpense, type RecurringExpenseEvent } from "./recurringExpense";
import { handleTransactionCsv, type TransactionCsvEvent } from "./transactionCsv";
import { getGroupMonthlyCashFlow, type MonthlyCashFlowEvent } from "./getGroupMonthlyCashFlow";
import { handleIncome, type IncomeEvent } from "./income";
import { handleMonthlyBudget, type BudgetEvent } from "./monthlyBudget";
import { getMonthlyGroupExpenseSummary, type MonthlySummaryEvent } from "./getMonthlyGroupExpenseSummary";
import { listGroupCategories, type ListCategoriesEvent } from "./groupCategories";
import { manageGroupCategory, type CategoryEvent } from "./manageGroupCategory";
import { deleteGroupExpense } from "./deleteGroupExpense";
import { listGroupExpenseApprovals } from "./listGroupExpenseApprovals";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { createHouseholdGroup } from "./createHouseholdGroup";
import { createGroupExpense } from "./createGroupExpense";
import { updateGroupExpense } from "./updateGroupExpense";
import { createGroupExpenseSplit } from "./createGroupExpenseSplit";
import { findRegisteredReceipt } from "./receiptRegistration";

import { listGroupExpenses } from "./listGroupExpenses";
import { renameHouseholdGroup } from "./renameHouseholdGroup";
import { getGroupExpense } from "./getGroupExpense";
import { submitGroupExpenseApproval } from "./submitGroupExpenseApproval";
import { decideGroupExpenseApproval } from "./decideGroupExpenseApproval";

import { getReceiptUrl, prepareReceiptUpload, recognizeReceipt } from "./receiptAccess";

type RecognizeEvent = Parameters<Schema["recognizeReceipt"]["functionHandler"]>[0];
type RegisteredReceiptEvent = Parameters<Schema["findRegisteredReceipt"]["functionHandler"]>[0];
type ReceiptUrlEvent = Parameters<Schema["getReceiptUrl"]["functionHandler"]>[0];
type ReceiptUploadEvent = Parameters<Schema["prepareReceiptUpload"]["functionHandler"]>[0];
type GetExpenseEvent = Parameters<Schema["getGroupExpense"]["functionHandler"]>[0];
type ListApprovalsEvent = Parameters<Schema["listGroupExpenseApprovals"]["functionHandler"]>[0];
type SubmitApprovalEvent = Parameters<Schema["submitGroupExpenseApproval"]["functionHandler"]>[0];
type DeleteExpenseEvent = Parameters<Schema["deleteGroupExpense"]["functionHandler"]>[0];
type DecideApprovalEvent = Parameters<Schema["decideGroupExpenseApproval"]["functionHandler"]>[0];

type PendingApprovalEvent = Parameters<Schema["listGroupPendingApprovals"]["functionHandler"]>[0];
type ListExpenseEvent = Parameters<Schema["listGroupExpenses"]["functionHandler"]>[0];
type RenameGroupEvent = Parameters<Schema["renameHouseholdGroup"]["functionHandler"]>[0];
type AccessEvent = Parameters<Schema["checkHouseholdGroupAccess"]["functionHandler"]>[0];
type CreateEvent = Parameters<Schema["createHouseholdGroupWithOwner"]["functionHandler"]>[0];
type CreateExpenseEvent = Parameters<Schema["createGroupExpense"]["functionHandler"]>[0];
type UpdateExpenseEvent = Parameters<Schema["updateGroupExpense"]["functionHandler"]>[0];
type SplitExpenseEvent = Parameters<Schema["createGroupExpenseSplit"]["functionHandler"]>[0];
type ResolverEvent =
    | RecurringExpenseEvent
    | TransactionCsvEvent
    | IncomeEvent
    | BudgetEvent
    | MonthlySummaryEvent
    | MonthlyCashFlowEvent
    | CategoryEvent
    | ListCategoriesEvent
    | (Pick<RecognizeEvent, "identity" | "arguments"> & { fieldName: "recognizeReceipt" })
    | (Pick<RegisteredReceiptEvent, "identity" | "arguments"> & { fieldName: "findRegisteredReceipt" })
    | (Pick<ReceiptUrlEvent, "identity" | "arguments"> & { fieldName: "getReceiptUrl" })
    | (Pick<ReceiptUploadEvent, "identity" | "arguments"> & { fieldName: "prepareReceiptUpload" })
    | (Pick<GetExpenseEvent, "identity" | "arguments"> & { fieldName: "getGroupExpense" })
    | (Pick<ListApprovalsEvent, "identity" | "arguments"> & { fieldName: "listGroupExpenseApprovals" })
    | (Pick<SubmitApprovalEvent, "identity" | "arguments"> & { fieldName: "submitGroupExpenseApproval" })
    | (Pick<DeleteExpenseEvent, "identity" | "arguments"> & { fieldName: "deleteGroupExpense" })
    | (Pick<DecideApprovalEvent, "identity" | "arguments"> & { fieldName: "decideGroupExpenseApproval" })
    | (Pick<PendingApprovalEvent, "identity" | "arguments"> & { fieldName: "listGroupPendingApprovals" })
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

    if (event.fieldName === "listRecurringExpenses" || event.fieldName === "saveRecurringExpense" ||
        event.fieldName === "generateRecurringExpense" || event.fieldName === "listRecurringExpenseOccurrences") {
        const recurring = process.env.RECURRING_EXPENSE_TABLE_NAME;
        const transaction = process.env.TRANSACTION_TABLE_NAME;
        const category = process.env.CATEGORY_TABLE_NAME;
        if (!recurring || !transaction || !category) throw new Error("Recurring expense storage is not configured.");
        return handleRecurringExpense(event, COGNITO_ISSUER, {
            group: HOUSEHOLD_GROUP_TABLE_NAME, membership: GROUP_MEMBER_TABLE_NAME, recurring, transaction, category,
        });
    }

    if (event.fieldName === "exportGroupTransactionCsv" || event.fieldName === "previewGroupTransactionCsv" ||
        event.fieldName === "importGroupTransactionCsv") {
        const income = process.env.INCOME_TABLE_NAME;
        const transaction = process.env.TRANSACTION_TABLE_NAME;
        const category = process.env.CATEGORY_TABLE_NAME;
        const request = process.env.APPROVAL_REQUEST_TABLE_NAME;
        const registration = process.env.RECEIPT_REGISTRATION_TABLE_NAME;
        if (!income || !transaction || !category || !request || !registration) {
            throw new Error("CSV storage is not configured.");
        }
        return handleTransactionCsv(event, COGNITO_ISSUER, {
            group: HOUSEHOLD_GROUP_TABLE_NAME, membership: GROUP_MEMBER_TABLE_NAME,
            income, transaction, category, request, registration,
        });
    }

    if (event.fieldName === "createGroupIncome" || event.fieldName === "updateGroupIncome" ||
        event.fieldName === "getGroupIncome" || event.fieldName === "listGroupIncome") {
        const income = process.env.INCOME_TABLE_NAME;
        if (!income) throw new Error("Income storage is not configured.");
        return handleIncome(event, COGNITO_ISSUER, {
            income, membership: GROUP_MEMBER_TABLE_NAME, group: HOUSEHOLD_GROUP_TABLE_NAME,
        });
    }

    if (event.fieldName === "getGroupMonthlyBudget" || event.fieldName === "saveGroupMonthlyBudget") {
        const budget = process.env.GROUP_MONTHLY_BUDGET_TABLE_NAME;
        const category = process.env.CATEGORY_TABLE_NAME;
        if (!budget || !category) throw new Error("Monthly budget storage is not configured.");
        return handleMonthlyBudget(event, COGNITO_ISSUER, {
            budget, category, membership: GROUP_MEMBER_TABLE_NAME, group: HOUSEHOLD_GROUP_TABLE_NAME,
        });
    }

    if (event.fieldName === "getGroupMonthlyCashFlow") {
        const income = process.env.INCOME_TABLE_NAME;
        const transaction = process.env.TRANSACTION_TABLE_NAME;
        if (!income || !transaction) {
            throw new Error("Cash flow storage is not configured.");
        }
        return getGroupMonthlyCashFlow(event, COGNITO_ISSUER, {
            membership: GROUP_MEMBER_TABLE_NAME,
            group: HOUSEHOLD_GROUP_TABLE_NAME,
            income,
            transaction,
        });
    }

    if (event.fieldName === "getMonthlyGroupExpenseSummary") {
        const { CATEGORY_TABLE_NAME, TRANSACTION_TABLE_NAME } = process.env;
        if (!CATEGORY_TABLE_NAME || !TRANSACTION_TABLE_NAME) {
            throw new Error("Monthly expense storage is not configured.");
        }
        return getMonthlyGroupExpenseSummary(event, COGNITO_ISSUER, {
            membership: GROUP_MEMBER_TABLE_NAME,
            group: HOUSEHOLD_GROUP_TABLE_NAME,
            category: CATEGORY_TABLE_NAME,
            transaction: TRANSACTION_TABLE_NAME,
        });
    }

    if (
        event.fieldName === "listGroupCategories" || event.fieldName === "createGroupCategory" || event.fieldName === "updateGroupCategory" ||
        event.fieldName === "archiveGroupCategory" || event.fieldName === "restoreGroupCategory"
    ) {
        const category = process.env.CATEGORY_TABLE_NAME;
        if (!category) {
            throw new Error("Category storage is not configured.");
        }
        const categoryTables = {
            membership: GROUP_MEMBER_TABLE_NAME,
            group: HOUSEHOLD_GROUP_TABLE_NAME,
            category,
        };
        return event.fieldName === "listGroupCategories"
            ? listGroupCategories(event, COGNITO_ISSUER, categoryTables)
            : manageGroupCategory(event, COGNITO_ISSUER, categoryTables);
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
        event.fieldName === "findRegisteredReceipt" ||
        event.fieldName === "prepareReceiptUpload" ||
        event.fieldName === "getGroupExpense" ||
        event.fieldName === "listGroupExpenseApprovals" ||
        event.fieldName === "submitGroupExpenseApproval" ||
        event.fieldName === "deleteGroupExpense" ||
        event.fieldName === "decideGroupExpenseApproval" ||
        event.fieldName === "listGroupPendingApprovals" ||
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
        if (event.fieldName === "getGroupExpense" || event.fieldName === "listGroupExpenses" ||
            event.fieldName === "listGroupPendingApprovals" ||
            event.fieldName === "listGroupExpenseApprovals" ||
            event.fieldName === "submitGroupExpenseApproval" || event.fieldName === "decideGroupExpenseApproval" ||
            event.fieldName === "deleteGroupExpense") {
            const { APPROVAL_REQUEST_TABLE_NAME, APPROVAL_HISTORY_TABLE_NAME } = process.env;
            if (!APPROVAL_REQUEST_TABLE_NAME || !APPROVAL_HISTORY_TABLE_NAME) {
                throw new Error("Approval storage is not configured.");
            }
            const expenseTables = { ...tables, request: APPROVAL_REQUEST_TABLE_NAME };
            if (event.fieldName === "getGroupExpense") {
                return getGroupExpense(event.identity, event.arguments, COGNITO_ISSUER, expenseTables);
            }
            if (event.fieldName === "listGroupExpenses") {
                return listGroupExpenses(event.identity, event.arguments, COGNITO_ISSUER, expenseTables);
            }
            const approvalReadOnly = process.env.APPROVAL_READ_ONLY === "1";
            if (event.fieldName === "listGroupPendingApprovals") {
                const page = await listGroupExpenses(event.identity, event.arguments, COGNITO_ISSUER, expenseTables, true);
                return { ...page, readOnly: approvalReadOnly };
            }
            const approvalTables = { ...expenseTables, history: APPROVAL_HISTORY_TABLE_NAME };
            if (event.fieldName === "listGroupExpenseApprovals") {
                return listGroupExpenseApprovals(event.identity, event.arguments, COGNITO_ISSUER, approvalTables, approvalReadOnly);
            }
            if (approvalReadOnly) {
                throw new Error("Approval writes are temporarily disabled.");
            }
            if (event.fieldName === "deleteGroupExpense") {
                return deleteGroupExpense(event.identity, event.arguments, COGNITO_ISSUER, approvalTables);
            }
            if (event.fieldName === "decideGroupExpenseApproval") {
                return decideGroupExpenseApproval(event.identity, event.arguments, COGNITO_ISSUER, approvalTables);
            }
            return submitGroupExpenseApproval(event.identity, event.arguments, COGNITO_ISSUER, approvalTables);
        }
        if (event.fieldName === "findRegisteredReceipt") {
            const registration = process.env.RECEIPT_REGISTRATION_TABLE_NAME;
            if (!registration) throw new Error("Receipt registration storage is not configured.");
            return findRegisteredReceipt(event.identity, event.arguments, COGNITO_ISSUER, { ...tables, registration });
        }
        const category = process.env.CATEGORY_TABLE_NAME;
        if (!category) throw new Error("Category storage is not configured.");
        const expenseWriteTables = { ...tables, category };
        if (event.fieldName === "updateGroupExpense") {
            return updateGroupExpense(event.identity, event.arguments, COGNITO_ISSUER, expenseWriteTables);
        }
        const registration = process.env.RECEIPT_REGISTRATION_TABLE_NAME;
        if (!registration) throw new Error("Receipt registration storage is not configured.");
        const creationTables = { ...expenseWriteTables, registration };
        if (event.fieldName === "createGroupExpense") {
            return createGroupExpense(event.identity, event.arguments, COGNITO_ISSUER, creationTables);
        }
        return createGroupExpenseSplit(event.identity, event.arguments, COGNITO_ISSUER, creationTables);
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
