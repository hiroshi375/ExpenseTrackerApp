import { createHash } from "node:crypto";
import { BatchGetCommand, GetCommand, TransactWriteCommand, type TransactWriteCommandInput } from "@aws-sdk/lib-dynamodb";
import { dynamo } from "./dynamo";
import { readOwnedReceiptBytes } from "./receiptAccess";
import { requireActiveHouseholdMembership } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import type { Schema } from "../../data/resource";

type Writes = NonNullable<TransactWriteCommandInput["TransactItems"]>;
type Member = { groupId: string; userId: string };
const MAX_EXPENSE_WRITE_OPERATIONS = 100;

function digest(value: string | Uint8Array) {
    return createHash("sha256").update(value).digest("hex");
}

async function readRegistration(table: string, id: string) {
    return (await dynamo.send(new GetCommand({
        TableName: table,
        Key: { id },
        ConsistentRead: true,
    }))).Item;
}

async function receiptClaimKey(key: string, membership: Member) {
    return "receipt:" + digest(JSON.stringify([
        membership.groupId, digest(await readOwnedReceiptBytes(key, membership)),
    ]));
}

export async function findRegisteredReceipt(
    identity: unknown,
    input: Schema["findRegisteredReceipt"]["args"],
    issuer: string,
    tables: { group: string; membership: string; transaction: string; registration: string },
): Promise<Schema["RegisteredReceiptMatch"]["type"]> {
    const reader = createAuthorizationReader(tables.membership, tables.group);
    const membership = await requireActiveHouseholdMembership(identity, input.groupId, issuer, reader);
    const claim = await readRegistration(tables.registration, await receiptClaimKey(input.receiptImage, membership));
    let expenseId: string | undefined;
    if (Array.isArray(claim?.expenseIds) && claim.expenseIds.length) {
        const result = await dynamo.send(new BatchGetCommand({
            RequestItems: {
                [tables.transaction]: {
                    Keys: claim.expenseIds.map((id: string) => ({ id })),
                    ConsistentRead: true,
                    ProjectionExpression: "id, groupId, deletedAt, #type",
                    ExpressionAttributeNames: { "#type": "type" },
                },
            },
        }));
        if (result.UnprocessedKeys?.[tables.transaction]?.Keys?.length) {
            throw new Error("Receipt lookup temporarily unavailable.");
        }
        const active = new Set((result.Responses?.[tables.transaction] ?? [])
            .filter((row) => row.groupId === membership.groupId && row.type === "expense" && row.deletedAt === undefined)
            .map((row) => row.id));
        expenseId = claim.expenseIds.find((id: string) => active.has(id));
    }
    await requireActiveHouseholdMembership(identity, input.groupId, issuer, reader);
    return { matched: Boolean(claim), expenseId };
}

function registrationWrite(table: string, item: { id: string; payloadDigest?: string; expenseIds?: string[] }): Writes[number] {
    return { Put: {
        TableName: table,
        Item: item,
        ConditionExpression: "attribute_not_exists(id)",
    } };
}

export async function saveExpenseRegistration({
    table, membership, requestId, payload, receiptKey, expenseIds, writes,
}: {
    table: string;
    membership: Member;
    requestId?: string | null;
    payload: unknown;
    receiptKey?: string;
    expenseIds: string[];
    writes: Writes;
}): Promise<string[]> {
    if (requestId != null && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
        throw new Error("INVALID_EXPENSE_REQUEST_ID");
    }
    const requestKey = requestId == null ? undefined : "request:" +
        digest(JSON.stringify([membership.groupId, membership.userId, requestId.toLowerCase()]));
    const payloadDigest = digest(JSON.stringify(payload));

    const replay = async () => {
        if (!requestKey) return;
        const previous = await readRegistration(table, requestKey);
        if (!previous) return;
        if (previous.payloadDigest !== payloadDigest) throw new Error("EXPENSE_REQUEST_CONFLICT");
        if (!Array.isArray(previous.expenseIds) || !previous.expenseIds.length ||
            previous.expenseIds.some((id: unknown) => typeof id !== "string")) {
            throw new Error("INVALID_EXPENSE_REGISTRATION");
        }
        return previous.expenseIds as string[];
    };

    const recorded = await replay();
    if (recorded) return recorded;

    const slotCount = Number(Boolean(requestKey)) + Number(Boolean(receiptKey));
    if (writes.length + slotCount > MAX_EXPENSE_WRITE_OPERATIONS) {
        throw new Error("明細・カテゴリ・登録照合の操作数が上限を超えています。");
    }
    const receiptClaim = receiptKey ? await receiptClaimKey(receiptKey, membership) : undefined;

    const registrationWrites: Writes = [];
    if (requestKey) registrationWrites.push(registrationWrite(table, {
        id: requestKey, payloadDigest, expenseIds,
    }));
    if (receiptClaim) registrationWrites.push(registrationWrite(table, { id: receiptClaim, expenseIds }));

    try {
        await dynamo.send(new TransactWriteCommand({
            TransactItems: [...registrationWrites, ...writes],
        }));
        return expenseIds;
    } catch (error) {
        // A committed write may have lost its response, or another caller may have won.
        const winner = await replay();
        if (winner) return winner;
        if (receiptClaim && await readRegistration(table, receiptClaim)) {
            // The identical request may have committed between the two reads.
            const concurrentReplay = await replay();
            if (concurrentReplay) return concurrentReplay;
            throw new Error("DUPLICATE_RECEIPT");
        }
        throw error;
    }
}
