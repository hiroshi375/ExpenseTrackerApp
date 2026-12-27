import { test } from "node:test";
import { strict as assert } from "node:assert";

import {
    classifyAutoGenerationError,
} from "../amplify/functions/recurringExpenseAutoGeneration/errorClassification";

import {
    AutoGenerationAuthorizationError,
} from "../amplify/functions/recurringExpenseAutoGeneration/authorization";

import {
    AutoGenerationConflictError,
} from "../amplify/functions/householdGroupApi/recurringExpenseGeneration";

test("01 認可不成立を分類する", () => {
    assert.deepEqual(
        classifyAutoGenerationError(
            new AutoGenerationAuthorizationError(),
        ),
        {
            category: "SKIPPED",
            code: "AUTHORIZATION_REJECTED",
        },
    );
});

test("02 ルール変更による競合を分類する", () => {
    assert.deepEqual(
        classifyAutoGenerationError(
            new AutoGenerationConflictError(),
        ),
        {
            category: "CONFLICT",
            code: "RULE_CONDITIONS_CHANGED",
        },
    );
});

test("03 DynamoDBの処理制限を分類する", () => {
    for (const name of [
        "ProvisionedThroughputExceededException",
        "ThrottlingException",
        "RequestLimitExceeded",
        "TooManyRequestsException",
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({ name }),
            {
                category: "RETRYABLE_FAILURE",
                code: "DYNAMODB_THROTTLED",
            },
        );
    }
});

test("04 AWSの一時的な障害を分類する", () => {
    for (const name of [
        "InternalServerError",
        "ServiceUnavailable",
        "ServiceUnavailableException",
        "TransactionInProgressException",
        "TransactionConflictException",
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({ name }),
            {
                category: "RETRYABLE_FAILURE",
                code: "AWS_TEMPORARY_FAILURE",
            },
        );
    }
});

test("05 通信障害をエラー名から分類する", () => {
    for (const name of [
        "TimeoutError",
        "NetworkingError",
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({ name }),
            {
                category: "RETRYABLE_FAILURE",
                code: "NETWORK_FAILURE",
            },
        );
    }
});

test("06 通信障害をエラーコードから分類する", () => {
    for (const code of [
        "ECONNRESET",
        "ECONNREFUSED",
        "ETIMEDOUT",
        "EAI_AGAIN",
        "EPIPE",
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({ code }),
            {
                category: "RETRYABLE_FAILURE",
                code: "NETWORK_FAILURE",
            },
        );
    }
});

test("07 AWSの権限不足を分類する", () => {
    for (const name of [
        "AccessDenied",
        "AccessDeniedException",
        "UnauthorizedOperation",
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({ name }),
            {
                category: "PERMANENT_FAILURE",
                code: "AWS_ACCESS_DENIED",
            },
        );
    }
});

test("08 AWSリソース不存在を分類する", () => {
    assert.deepEqual(
        classifyAutoGenerationError({
            name: "ResourceNotFoundException",
        }),
        {
            category: "PERMANENT_FAILURE",
            code: "AWS_RESOURCE_NOT_FOUND",
        },
    );
});

test("09 AWS入力不備を分類する", () => {
    for (const name of [
        "ValidationException",
        "SerializationException",
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({ name }),
            {
                category: "PERMANENT_FAILURE",
                code: "AWS_VALIDATION_FAILED",
            },
        );
    }
});

test("10 一時的なトランザクション障害を分類する", () => {
    for (const code of [
        "TransactionConflict",
        "ProvisionedThroughputExceeded",
        "ThrottlingError",
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({
                name: "TransactionCanceledException",
                CancellationReasons: [
                    { Code: "None" },
                    { Code: code },
                ],
            }),
            {
                category: "RETRYABLE_FAILURE",
                code: "TRANSACTION_TEMPORARY_FAILURE",
            },
        );
    }
});

test("11 トランザクションの設定不備を分類する", () => {
    for (const code of [
        "ValidationError",
        "ItemCollectionSizeLimitExceeded",
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({
                name: "TransactionCanceledException",
                CancellationReasons: [
                    { Code: code },
                ],
            }),
            {
                category: "PERMANENT_FAILURE",
                code: "TRANSACTION_VALIDATION_FAILED",
            },
        );
    }
});

test("12 条件不一致をルール変更と断定しない", () => {
    assert.deepEqual(
        classifyAutoGenerationError({
            name: "TransactionCanceledException",
            CancellationReasons: [
                { Code: "ConditionalCheckFailed" },
            ],
        }),
        {
            category: "UNKNOWN_FAILURE",
            code: "TRANSACTION_CONDITION_FAILED",
        },
    );
});

test("13 恒久的な失敗を一時障害より優先する", () => {
    assert.deepEqual(
        classifyAutoGenerationError({
            name: "TransactionCanceledException",
            CancellationReasons: [
                { Code: "ThrottlingError" },
                { Code: "ValidationError" },
            ],
        }),
        {
            category: "PERMANENT_FAILURE",
            code: "TRANSACTION_VALIDATION_FAILED",
        },
    );
});

test("14 キャンセル理由が不明な場合を分類する", () => {
    for (const reasons of [
        undefined,
        [],
        [{ Code: "None" }],
        [{ Code: "UnknownCode" }],
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError({
                name: "TransactionCanceledException",
                CancellationReasons: reasons,
            }),
            {
                category: "UNKNOWN_FAILURE",
                code: "TRANSACTION_CANCELLED",
            },
        );
    }
});

test("15 単独の条件不一致を分類する", () => {
    assert.deepEqual(
        classifyAutoGenerationError({
            name: "ConditionalCheckFailedException",
        }),
        {
            category: "UNKNOWN_FAILURE",
            code: "CONDITION_CHECK_FAILED",
        },
    );
});

test("16 不明なエラーを安全に分類する", () => {
    for (const error of [
        undefined,
        null,
        "unknown error",
        123,
        {},
        new Error("unknown error"),
    ]) {
        assert.deepEqual(
            classifyAutoGenerationError(error),
            {
                category: "UNKNOWN_FAILURE",
                code: "UNCLASSIFIED_ERROR",
            },
        );
    }
});

test("17 エラー分類結果に機密情報を含めない", () => {
    const secret = "PRIVATE_TEST_INFORMATION";

    const result = classifyAutoGenerationError({
        name: "AccessDeniedException",
        message: secret,
        stack: secret,
        userId: secret,
        groupId: secret,
        request: {
            token: secret,
        },
    });

    assert.ok(
        !JSON.stringify(result).includes(secret),
    );

    assert.deepEqual(
        Object.keys(result).sort(),
        ["category", "code"],
    );
});

test("18 未知のエラー名やコードを出力しない", () => {
    const secret = "PRIVATE_UNKNOWN_ERROR";

    const result = classifyAutoGenerationError({
        name: secret,
        code: secret,
        message: secret,
    });

    assert.ok(
        !JSON.stringify(result).includes(secret),
    );

    assert.equal(
        result.code,
        "UNCLASSIFIED_ERROR",
    );
});

test("19 条件不一致と一時障害の混在を分類する", () => {
    assert.deepEqual(
        classifyAutoGenerationError({
            name: "TransactionCanceledException",
            CancellationReasons: [
                { Code: "ConditionalCheckFailed" },
                { Code: "ThrottlingError" },
            ],
        }),
        {
            category: "UNKNOWN_FAILURE",
            code: "TRANSACTION_CONDITION_FAILED",
        },
    );
});

test("20 未知の理由と一時障害の混在を分類する", () => {
    assert.deepEqual(
        classifyAutoGenerationError({
            name: "TransactionCanceledException",
            CancellationReasons: [
                { Code: "UnknownCode" },
                { Code: "ThrottlingError" },
            ],
        }),
        {
            category: "UNKNOWN_FAILURE",
            code: "TRANSACTION_CANCELLED",
        },
    );
});
