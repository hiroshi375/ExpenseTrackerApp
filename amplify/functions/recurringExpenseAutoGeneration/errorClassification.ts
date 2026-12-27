import {
    AutoGenerationConflictError,
} from "../householdGroupApi/recurringExpenseGeneration";

import {
    AutoGenerationAuthorizationError,
} from "./authorization";

// ==================================================
// 1. エラー分類
// ==================================================

export type AutoGenerationErrorCategory =
    | "SKIPPED"
    | "CONFLICT"
    | "RETRYABLE_FAILURE"
    | "PERMANENT_FAILURE"
    | "UNKNOWN_FAILURE";

export type ClassifiedAutoGenerationError = {
    category: AutoGenerationErrorCategory;
    code: string;
};

// ==================================================
// 2. 安全なエラー情報の取得
// ==================================================

function readProperty(
    value: unknown,
    key: string,
): unknown {
    if (
        typeof value !== "object" ||
        value === null
    ) {
        return undefined;
    }

    return (value as Record<string, unknown>)[key];
}

function classified(
    category: AutoGenerationErrorCategory,
    code: string,
): ClassifiedAutoGenerationError {
    return { category, code };
}

// ==================================================
// 3. DynamoDBトランザクションエラーの分類
// ==================================================

function classifyTransactionCancellation(
    error: unknown,
): ClassifiedAutoGenerationError {
    const reasons = readProperty(
        error,
        "CancellationReasons",
    );

    if (!Array.isArray(reasons)) {
        return classified(
            "UNKNOWN_FAILURE",
            "TRANSACTION_CANCELLED",
        );
    }

    const codes = reasons.map(
        (reason: unknown) =>
            readProperty(reason, "Code"),
    ).filter(
        (code) => code !== "None",
    );

    // 設定不備などの恒久的なエラーを優先する。
    if (
        codes.includes("ValidationError") ||
        codes.includes(
            "ItemCollectionSizeLimitExceeded",
        )
    ) {
        return classified(
            "PERMANENT_FAILURE",
            "TRANSACTION_VALIDATION_FAILED",
        );
    }

    // 条件不一致だけでは、どの条件が
    // 不成立だったかを断定できない。
    if (codes.includes("ConditionalCheckFailed")) {
        return classified(
            "UNKNOWN_FAILURE",
            "TRANSACTION_CONDITION_FAILED",
        );
    }

    const retryableCodes = new Set([
        "TransactionConflict",
        "ProvisionedThroughputExceeded",
        "ThrottlingError",
    ]);

    if (
        codes.length > 0 &&
        codes.every(
            (code) =>
                typeof code === "string" &&
                retryableCodes.has(code),
        )
    ) {
        return classified(
            "RETRYABLE_FAILURE",
            "TRANSACTION_TEMPORARY_FAILURE",
        );
    }

    return classified(
        "UNKNOWN_FAILURE",
        "TRANSACTION_CANCELLED",
    );
}

// ==================================================
// 4. 共通エラー分類処理
// ==================================================

export function classifyAutoGenerationError(
    error: unknown,
): ClassifiedAutoGenerationError {
    if (
        error instanceof
        AutoGenerationAuthorizationError
    ) {
        return classified(
            "SKIPPED",
            "AUTHORIZATION_REJECTED",
        );
    }

    if (
        error instanceof
        AutoGenerationConflictError
    ) {
        return classified(
            "CONFLICT",
            "RULE_CONDITIONS_CHANGED",
        );
    }

    const name = readProperty(error, "name");

    switch (name) {
        case "TransactionCanceledException":
            return classifyTransactionCancellation(
                error,
            );

        case "ProvisionedThroughputExceededException":
        case "ThrottlingException":
        case "RequestLimitExceeded":
        case "TooManyRequestsException":
            return classified(
                "RETRYABLE_FAILURE",
                "DYNAMODB_THROTTLED",
            );

        case "InternalServerError":
        case "ServiceUnavailable":
        case "ServiceUnavailableException":
        case "TransactionInProgressException":
        case "TransactionConflictException":
            return classified(
                "RETRYABLE_FAILURE",
                "AWS_TEMPORARY_FAILURE",
            );

        case "TimeoutError":
        case "NetworkingError":
            return classified(
                "RETRYABLE_FAILURE",
                "NETWORK_FAILURE",
            );

        case "AccessDenied":
        case "AccessDeniedException":
        case "UnauthorizedOperation":
            return classified(
                "PERMANENT_FAILURE",
                "AWS_ACCESS_DENIED",
            );

        case "ResourceNotFoundException":
            return classified(
                "PERMANENT_FAILURE",
                "AWS_RESOURCE_NOT_FOUND",
            );

        case "ValidationException":
        case "SerializationException":
            return classified(
                "PERMANENT_FAILURE",
                "AWS_VALIDATION_FAILED",
            );

        case "ConditionalCheckFailedException":
            return classified(
                "UNKNOWN_FAILURE",
                "CONDITION_CHECK_FAILED",
            );
    }

    const code = readProperty(error, "code");

    switch (code) {
        case "ECONNRESET":
        case "ECONNREFUSED":
        case "ETIMEDOUT":
        case "EAI_AGAIN":
        case "EPIPE":
            return classified(
                "RETRYABLE_FAILURE",
                "NETWORK_FAILURE",
            );
    }

    return classified(
        "UNKNOWN_FAILURE",
        "UNCLASSIFIED_ERROR",
    );
}
