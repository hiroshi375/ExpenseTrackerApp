import type { Context } from "aws-lambda";

import {
    isRecurringDate,
    recurringToday,
} from "../householdGroupApi/recurringExpenseCalendar";

import {
    type RecurringExpenseTables,
} from "../householdGroupApi/recurringExpenseGeneration";

import {
    runRecurringExpenseAutoGeneration,
    type AutoGenerationResult,
} from "./autoGeneration";

import {
    classifyAutoGenerationError,
    type ClassifiedAutoGenerationError,
} from "./errorClassification";

import {
    parseScheduledTimestamp,
} from "./scheduleGuard";

// ==================================================
// 1. 実行管理・エラー定義
// ==================================================

type ExecutionStage =
    | "ENABLEMENT_CHECK"
    | "EVENT_VALIDATION"
    | "CONFIGURATION"
    | "AUTO_GENERATION";

type DisabledExecutionResult = {
    status: "DISABLED";
};

type HandlerExecutionResult =
    | AutoGenerationResult
    | DisabledExecutionResult;

type ConfigurationErrorCode =
    | "INVALID_SCHEDULE_EVENT"
    | "MISSING_ENVIRONMENT_VARIABLE"
    | "INVALID_AUTO_GENERATION_CONFIG"
    | "INVALID_AUTO_GENERATION_ENABLED";

class ExecutionConfigurationError extends Error {
    constructor(
        readonly code: ConfigurationErrorCode,
        message: string,
    ) {
        super(message);
        this.name = "ExecutionConfigurationError";
    }
}

function classifyExecutionError(
    error: unknown,
): ClassifiedAutoGenerationError {
    if (error instanceof ExecutionConfigurationError) {
        return {
            category: "PERMANENT_FAILURE",
            code: error.code,
        };
    }

    return classifyAutoGenerationError(error);
}

// ==================================================
// 2. 実行イベントの確認
// ==================================================

function resolveTargetDate(event: unknown): {
    targetDate: string;
    scheduledTime: string;
} {
    if (
        typeof event !== "object" ||
        event === null ||
        !("scheduledTime" in event) ||
        typeof event.scheduledTime !== "string"
    ) {
        throw new ExecutionConfigurationError(
            "INVALID_SCHEDULE_EVENT",
            "Invalid auto generation scheduled time.",
        );
    }

    const timestamp =
        parseScheduledTimestamp(event.scheduledTime);

    if (
        timestamp === undefined ||
        timestamp > Date.now()
    ) {
        throw new ExecutionConfigurationError(
            "INVALID_SCHEDULE_EVENT",
            "Invalid auto generation scheduled time.",
        );
    }

    return {
        targetDate: recurringToday(timestamp),
        scheduledTime: new Date(timestamp).toISOString(),
    };
}

// ==================================================
// 3. 環境変数の確認
// ==================================================

function requireEnvironment(
    value: string | undefined,
): string {
    if (
        typeof value !== "string" ||
        !value.trim()
    ) {
        throw new ExecutionConfigurationError(
            "MISSING_ENVIRONMENT_VARIABLE",
            "Required environment variable is missing.",
        );
    }

    return value;
}

/**
 * 自動生成の明示的な有効化状態を確認する。
 *
 * true  : 自動生成処理を許可する。
 * false : DynamoDBへアクセスせず正常終了する。
 * その他: 設定エラーとして処理を停止する。
 */
function readAutoGenerationEnabled(): boolean {
    const value =
        process.env.AUTO_GENERATION_ENABLED;

    if (value === "true") {
        return true;
    }

    if (value === "false") {
        return false;
    }

    throw new ExecutionConfigurationError(
        "INVALID_AUTO_GENERATION_ENABLED",
        "Invalid auto generation enabled configuration.",
    );
}

function readTables(): RecurringExpenseTables {
    const tables: RecurringExpenseTables = {
        group: requireEnvironment(
            process.env.HOUSEHOLD_GROUP_TABLE_NAME,
        ),

        membership: requireEnvironment(
            process.env.GROUP_MEMBER_TABLE_NAME,
        ),

        recurring: requireEnvironment(
            process.env.RECURRING_EXPENSE_TABLE_NAME,
        ),

        transaction: requireEnvironment(
            process.env.TRANSACTION_TABLE_NAME,
        ),

        category: requireEnvironment(
            process.env.CATEGORY_TABLE_NAME,
        ),
    };

    const tableNames = Object.values(tables);

    if (
        new Set(tableNames).size !== tableNames.length
    ) {
        throw new ExecutionConfigurationError(
            "INVALID_AUTO_GENERATION_CONFIG",
            "Invalid auto generation table configuration.",
        );
    }

    return tables;
}

function readAutoGenerationStartDate(): string {
    const value = requireEnvironment(
        process.env.AUTO_GENERATION_START_DATE,
    );

    if (!isRecurringDate(value)) {
        throw new ExecutionConfigurationError(
            "INVALID_AUTO_GENERATION_CONFIG",
            "Invalid auto generation start date.",
        );
    }

    return value;
}

// ==================================================
// 4. 実行時間の集計
// ==================================================

function executionTiming(startedAtMs: number): {
    startedAt: string;
    finishedAt: string;
    durationMs: number;
} {
    const finishedAtMs = Date.now();

    return {
        startedAt:
            new Date(startedAtMs).toISOString(),

        finishedAt:
            new Date(finishedAtMs).toISOString(),

        durationMs:
            Math.max(0, finishedAtMs - startedAtMs),
    };
}

// ==================================================
// 5. 自動生成専用Lambda
// ==================================================

export async function handler(
    event: unknown,
    context?: Pick<Context, "awsRequestId">,
): Promise<HandlerExecutionResult> {
    const startedAtMs = Date.now();

    const requestId =
        context?.awsRequestId ?? null;

    const logBase = {
        event: "recurringExpenseAutoGeneration",
        requestId,
    };

    let stage: ExecutionStage =
        "ENABLEMENT_CHECK";

    let targetDate: string | undefined;
    let scheduledTime: string | undefined;

    let result: AutoGenerationResult;

    // 実行イベントの検証前に開始ログを出力する。
    console.info(
        JSON.stringify({
            ...logBase,
            status: "STARTED",
            startedAt:
                new Date(startedAtMs).toISOString(),
        }),
    );

    try {
        // 明示的に有効化されていない限り、
        // 実行イベントの検証やDynamoDBアクセスへ進まない。
        if (!readAutoGenerationEnabled()) {
            console.info(
                JSON.stringify({
                    ...logBase,
                    status: "DISABLED",
                    ...executionTiming(startedAtMs),
                }),
            );

            return {
                status: "DISABLED",
            };
        }

        stage = "EVENT_VALIDATION";

        const schedule = resolveTargetDate(event);

        targetDate = schedule.targetDate;
        scheduledTime = schedule.scheduledTime;

        stage = "CONFIGURATION";

        const autoGenerationStartDate =
            readAutoGenerationStartDate();

        const tables = readTables();

        stage = "AUTO_GENERATION";

        result =
            await runRecurringExpenseAutoGeneration({
                tables,
                targetDate,
                scheduledTime,
                autoGenerationStartDate,
            });

    } catch (error) {
        const failure =
            classifyExecutionError(error);

        // 未加工の例外情報はログに出力しない。
        console.warn(
            JSON.stringify({
                ...logBase,
                status: "FAILED",
                stage,
                targetDate,
                scheduledTime,

                errorCategory: failure.category,
                errorCode: failure.code,

                ...executionTiming(startedAtMs),
            }),
        );

        // 設定エラーは固定メッセージのみ返す。
        if (
            error instanceof
            ExecutionConfigurationError
        ) {
            throw new Error(error.message);
        }

        // AWSエラーの詳細・機密情報は返さない。
        throw new Error(
            "Recurring expense auto generation failed.",
        );
    }

    const hasFailures =
        result.failedRules > 0 ||
        result.failedOccurrences > 0 ||
        result.conflictOccurrences > 0;

    // 一部失敗を含む実行結果はtry-catchの外で処理する。
    // FAILEDログの重複出力を防止する。
    console.info(
        JSON.stringify({
            ...logBase,

            status: hasFailures
                ? "PARTIAL_FAILURE"
                : "COMPLETED",

            ...result,

            ...executionTiming(startedAtMs),
        }),
    );

    if (hasFailures) {
        throw new Error(
            "Recurring expense auto generation partially failed.",
        );
    }

    return result;
}
