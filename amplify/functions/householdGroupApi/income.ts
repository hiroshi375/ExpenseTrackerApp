import { createHash } from "node:crypto";
import { GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { INCOME_DATE_INDEX } from "../../data/incomeIndexes";
import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { dynamo } from "./dynamo";
import { activeMembershipConditions } from "./expenseWrite";

type Operation = "createGroupIncome" | "updateGroupIncome" | "getGroupIncome" | "listGroupIncome";
export type IncomeEvent = {
    [Name in Operation]: { fieldName: Name; identity: unknown; arguments: Schema[Name]["args"] };
}[Operation];

type Tables = { membership: string; group: string; income: string };
type IncomeDetails = Pick<Schema["createGroupIncome"]["args"], "title" | "amount" | "receivedOn" | "category">;
type IncomeRecord = IncomeDetails & {
    groupId: string;
    incomeId: string;
    dateIncomeKey: string;
    createFingerprint: string;
    createdByUserId: string;
    updatedByUserId: string;
    createdAt: string;
    updatedAt: string;
    version: number;
};

const monthPattern = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const categories = new Set(["SALARY", "SIDE_INCOME", "OTHER", "UNCATEGORIZED"]);

function isCalendarDate(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !monthPattern.test(value.slice(0, 7))) return false;
    const date = new Date(value + "T00:00:00.000Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizeDetails({ title, amount, receivedOn, category }: IncomeDetails): IncomeDetails {
    const trimmed = title.trim();
    if (!trimmed || trimmed.length > 120 || !Number.isSafeInteger(amount) || amount < 1 ||
        !isCalendarDate(receivedOn) || !categories.has(category)) {
        throw new Error("Invalid income details.");
    }
    return { title: trimmed, amount, receivedOn, category };
}

async function readIncome(tables: Tables, groupId: string, incomeId: string) {
    const { Item } = await dynamo.send(new GetCommand({
        TableName: tables.income,
        Key: { groupId, incomeId },
        ConsistentRead: true,
    }));
    return Item as IncomeRecord | undefined;
}

function asResult(row: IncomeRecord) {
    const { groupId, incomeId, title, amount, receivedOn, category, version,
        createdByUserId, updatedByUserId, createdAt, updatedAt } = row;
    return { groupId, incomeId, title, amount, receivedOn, category, version,
        createdByUserId, updatedByUserId, createdAt, updatedAt };
}

function isIncomeConditionFailure(error: unknown) {
    if (!(error instanceof Error) || error.name !== "TransactionCanceledException") return false;
    const reasons = (error as Error & { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
    return reasons?.[0]?.Code === "None" && reasons[1]?.Code === "None" &&
        reasons[2]?.Code === "ConditionalCheckFailed";
}

export async function handleIncome(event: IncomeEvent, issuer: string, tables: Tables) {
    const membership = await requireActiveHouseholdMembership(event.identity, event.arguments.groupId, issuer,
        createAuthorizationReader(tables.membership, tables.group));
    const { groupId, userId, role } = membership;

    if (event.fieldName === "listGroupIncome") {
        const { month, cursor } = event.arguments;
        if (!monthPattern.test(month)) throw new Error("Month must be YYYY-MM.");
        // receivedOn is a Japan-local calendar date, so no UTC conversion belongs in the query.
        let startKey;
        if (cursor != null) {
            const [date, incomeId, extra] = cursor.split("#");
            if (extra !== undefined || !isCalendarDate(date) || !date.startsWith(month + "-") ||
                !idPattern.test(incomeId)) throw new Error("Invalid income cursor.");
            startKey = { groupId, incomeId, dateIncomeKey: cursor };
        }
        const page = await dynamo.send(new QueryCommand({
            TableName: tables.income,
            IndexName: INCOME_DATE_INDEX,
            KeyConditionExpression: "groupId = :groupId AND begins_with(dateIncomeKey, :month)",
            ExpressionAttributeValues: { ":groupId": groupId, ":month": month + "-" },
            ScanIndexForward: false,
            ExclusiveStartKey: startKey,
            Limit: 50,
        }));
        return {
            items: (page.Items ?? []).map((item) => asResult(item as IncomeRecord)),
            nextCursor: page.LastEvaluatedKey?.dateIncomeKey as string | undefined,
        };
    }

    const { incomeId } = event.arguments;
    if (!idPattern.test(incomeId)) throw new Error("Invalid income ID.");
    const current = await readIncome(tables, groupId, incomeId);
    if (event.fieldName === "getGroupIncome") {
        if (!current) throw new Error("Income not found.");
        return asResult(current);
    }

    const details = normalizeDetails(event.arguments);
    const now = new Date().toISOString();
    const dateIncomeKey = details.receivedOn + "#" + incomeId;
    const conditions = activeMembershipConditions(tables, membership);
    if (event.fieldName === "createGroupIncome") {
        const createFingerprint = createHash("sha256").update(JSON.stringify(details)).digest("hex");
        function replay(row: IncomeRecord) {
            if (row.createdByUserId !== userId || row.createFingerprint !== createFingerprint) {
                throw new Error("Income ID already used.");
            }
            return asResult(row);
        }
        if (current) return replay(current);
        const item: IncomeRecord = {
            groupId, incomeId, dateIncomeKey, createFingerprint, ...details,
            createdByUserId: userId, updatedByUserId: userId, createdAt: now, updatedAt: now, version: 1,
        };
        try {
            await dynamo.send(new TransactWriteCommand({
                TransactItems: [...conditions, { Put: {
                    TableName: tables.income,
                    Item: { ...item, __typename: "Income" },
                    ConditionExpression: "attribute_not_exists(incomeId)",
                } }],
            }));
        } catch (error) {
            if (!isIncomeConditionFailure(error)) throw error;
            const existing = await readIncome(tables, groupId, incomeId);
            if (!existing) throw error;
            return replay(existing);
        }
        return asResult(item);
    }

    if (!current || (current.createdByUserId !== userId && role !== "OWNER" && role !== "ADMIN")) {
        throw new Error("Unauthorized.");
    }
    const { expectedVersion } = event.arguments;
    if (current.version !== expectedVersion) throw new Error("Income has changed. Reload it before editing.");
    const item: IncomeRecord = {
        ...current, ...details, dateIncomeKey, updatedByUserId: userId, updatedAt: now, version: current.version + 1,
    };
    try {
        await dynamo.send(new TransactWriteCommand({
            TransactItems: [...conditions, { Put: {
                TableName: tables.income,
                Item: item,
                ConditionExpression: "#version = :expectedVersion AND createdByUserId = :creator",
                ExpressionAttributeNames: { "#version": "version" },
                ExpressionAttributeValues: { ":expectedVersion": expectedVersion, ":creator": current.createdByUserId },
            } }],
        }));
    } catch (error) {
        if (!isIncomeConditionFailure(error)) throw error;
        throw new Error("Income has changed. Reload it before editing.");
    }
    return asResult(item);
}
