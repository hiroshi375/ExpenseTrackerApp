import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { createHouseholdGroup } from "./createHouseholdGroup";
import { createGroupExpense } from "./createGroupExpense";
import { updateGroupExpense } from "./updateGroupExpense";
import { createGroupExpenseSplit } from "./createGroupExpenseSplit";

type AccessEvent = Parameters<Schema["checkHouseholdGroupAccess"]["functionHandler"]>[0];
type CreateEvent = Parameters<Schema["createHouseholdGroupWithOwner"]["functionHandler"]>[0];
type CreateExpenseEvent = Parameters<Schema["createGroupExpense"]["functionHandler"]>[0];
type UpdateExpenseEvent = Parameters<Schema["updateGroupExpense"]["functionHandler"]>[0];
type SplitExpenseEvent = Parameters<Schema["createGroupExpenseSplit"]["functionHandler"]>[0];
type ResolverEvent =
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
