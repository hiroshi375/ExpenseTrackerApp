import { randomUUID } from "node:crypto";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type { Schema } from "../../data/resource";
import { requireActiveHouseholdMembership, requireCognitoUserId } from "./authorization";
import { createAuthorizationReader } from "./authorizationReader";
import { recognizeJpeg } from "../receiptRecognition/recognizeJpeg";
import { dynamo } from "./dynamo";

// The mobile client supplies the object body after the URL has been signed.
const s3 = new S3Client({ requestChecksumCalculation: "WHEN_REQUIRED" });
const MAX_SIZE = 5 * 1024 * 1024;
const JPEG = "image/jpeg";
const UUID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.jpg$/;
type Tables = { membership: string; group: string; transaction: string };

function bucket() {
    if (!process.env.RECEIPT_BUCKET) throw new Error("Receipt storage is not configured.");
    return process.env.RECEIPT_BUCKET;
}

function uploadPrefix(groupId: string, userId: string) {
    return `group-receipt/${encodeURIComponent(groupId)}/${encodeURIComponent(userId)}/`;
}

async function loadExpenseReceipt(expenseId: string, table: string) {
    const { Item } = await dynamo.send(new GetCommand({
        TableName: table,
        Key: { id: expenseId },
        ConsistentRead: true,
        ProjectionExpression: "#type, deletedAt, groupId, createdByUserId, receiptImage",
        ExpressionAttributeNames: { "#type": "type" },
    }));
    if (!Item || Item.deletedAt !== undefined || Item.type !== "expense") throw new Error("Unauthorized.");
    return Item;
}

async function requireReceiptWriter(
    identity: unknown,
    input: { groupId?: string | null; expenseId?: string | null },
    issuer: string,
    tables: Tables,
) {
    const userId = requireCognitoUserId(identity, issuer);
    if (Boolean(input.groupId) === Boolean(input.expenseId)) {
        throw new Error("Invalid receipt target.");
    }

    let groupId = input.groupId;
    if (input.expenseId) {
        const expense = await loadExpenseReceipt(input.expenseId, tables.transaction);
        if (expense.createdByUserId !== userId) throw new Error("Unauthorized.");
        groupId = expense.groupId;
    }

    return requireActiveHouseholdMembership(
        identity, groupId, issuer, createAuthorizationReader(tables.membership, tables.group),
    );
}

export async function prepareReceiptUpload(
    identity: unknown,
    input: Schema["prepareReceiptUpload"]["args"],
    issuer: string,
    tables: Tables,
) {
    if (!Number.isInteger(input.size) || input.size < 1 || input.size > MAX_SIZE) {
        throw new Error("Invalid receipt size.");
    }
    const { groupId, userId } = await requireReceiptWriter(identity, input, issuer, tables);
    const key = uploadPrefix(groupId, userId) + randomUUID() + ".jpg";
    const url = await getSignedUrl(s3, new PutObjectCommand({
        Bucket: bucket(),
        Key: key,
        ContentType: JPEG,
        ContentLength: input.size,
        IfNoneMatch: "*",
    }), {
        expiresIn: 120,
        signableHeaders: new Set(["content-type", "content-length", "if-none-match"]),
    });
    return { key, url };
}

export async function getReceiptUrl(
    identity: unknown,
    expenseId: string,
    issuer: string,
    tables: Tables,
) {
    requireCognitoUserId(identity, issuer);
    const expense = await loadExpenseReceipt(expenseId, tables.transaction);
    const { groupId } = await requireActiveHouseholdMembership(
        identity, expense.groupId, issuer, createAuthorizationReader(tables.membership, tables.group),
    );
    const key = expense.receiptImage;
    if (typeof key !== "string" || !(
        /^receipt\/[^/]+$/.test(key) ||
        key.startsWith(`group-receipt/${encodeURIComponent(groupId)}/`)
    )) {
        throw new Error("Receipt unavailable.");
    }
    return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket(), Key: key }), { expiresIn: 60 });
}

export async function validateReceiptAttachment(
    key: string | null | undefined,
    membership: { groupId: string; userId: string },
) {
    if (key == null) return;

    requireOwnedReceiptKey(key, membership);
    const object = await s3.send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
    validateReceiptMetadata(object);
}

function validateReceiptMetadata(object: { ContentType?: string; ContentLength?: number }) {
    if (object.ContentType !== JPEG || !object.ContentLength || object.ContentLength > MAX_SIZE) {
        throw new Error("Invalid receipt object.");
    }
}


function requireOwnedReceiptKey(key: string, membership: { groupId: string; userId: string }) {
    const prefix = uploadPrefix(membership.groupId, membership.userId);
    if (!key.startsWith(prefix) || !UUID_PATTERN.test(key.slice(prefix.length))) {
        throw new Error("Unauthorized receipt.");
    }

}

export async function recognizeReceipt(
    identity: unknown,
    input: Schema["recognizeReceipt"]["args"],
    issuer: string,
    tables: Tables,
) {
    const membership = await requireReceiptWriter(identity, input, issuer, tables);
    const bytes = await readOwnedReceiptBytes(input.key, membership);
    // A membership may have changed while S3 was being read.
    await requireReceiptWriter(identity, input, issuer, tables);
    return recognizeJpeg(bytes);
}

export async function readOwnedReceiptBytes(key: string, membership: { groupId: string; userId: string }) {
    requireOwnedReceiptKey(key, membership);
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
    validateReceiptMetadata(object);
    if (!object.Body) throw new Error("Receipt unavailable.");
    const bytes = await object.Body.transformToByteArray();
    if (bytes.length !== object.ContentLength || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
        throw new Error("Invalid JPEG.");
    }
    return bytes;
}
