import {
    isRecurringDate,
    recurringToday,
} from "../householdGroupApi/recurringExpenseCalendar";

import {
    findRecurringExpenseDueDates,
} from "../householdGroupApi/recurringExpenseDueDates";

import {
    generateRecurringExpense,
    type RecurringExpenseTables,
} from "../householdGroupApi/recurringExpenseGeneration";

import {
    readActiveRecurringExpenseRules,
} from "./ruleReader";

import {
    requireAutoGenerationMembership,
} from "./authorization";

import {
    checkRuleSchedule,
    parseScheduledTimestamp,
} from "./scheduleGuard";

import {
    classifyAutoGenerationError,
    type ClassifiedAutoGenerationError,
} from "./errorClassification";

// ==================================================
// 1. 自動生成の入力・実行結果
// ==================================================

export type AutoGenerationInput = {
    tables: RecurringExpenseTables;
    targetDate: string;
    scheduledTime: string;
    autoGenerationStartDate: string;
};


export type AutoGenerationResult = {
    targetDate: string;
    scheduledTime: string;
    autoGenerationStartDate: string;

    scannedRules: number;
    dueRules: number;
    dueOccurrences: number;

    completedOccurrences: number;
    unauthorizedOccurrences: number;
    conflictOccurrences: number;
    failedOccurrences: number;

    failedRules: number;

    retryableFailures: number;
    permanentFailures: number;
    unknownFailures: number;

    skippedChangedRules: number;
    skippedInvalidTimestampRules: number;
};


// ==================================================
// 2. 実行条件の確認
// ==================================================

function validateInput(
    input: AutoGenerationInput,
): void {
    const {
        tables,
        targetDate,
        scheduledTime,
        autoGenerationStartDate,
    } = input;

    const scheduledTimestamp =
        parseScheduledTimestamp(scheduledTime);

    if (
        scheduledTimestamp === undefined ||
        scheduledTimestamp > Date.now() ||
        recurringToday(scheduledTimestamp) !== targetDate
    ) {
        throw new Error(
            "Invalid auto generation scheduled time.",
        );
    }

    if (
        typeof targetDate !== "string" ||
        !isRecurringDate(targetDate) ||
        targetDate > recurringToday()
    ) {
        throw new Error(
            "Invalid auto generation target date.",
        );
    }

    if (
        typeof autoGenerationStartDate !== "string" ||
        !isRecurringDate(autoGenerationStartDate)
    ) {
        throw new Error(
            "Invalid auto generation start date.",
        );
    }

    const tableNames = [
        tables.group,
        tables.membership,
        tables.recurring,
        tables.transaction,
        tables.category,
    ];

    if (
        tableNames.some(
            (name) =>
                typeof name !== "string" ||
                !name.trim(),
        ) ||
        new Set(tableNames).size !== tableNames.length
    ) {
        throw new Error(
            "Invalid auto generation table configuration.",
        );
    }
}


// ==================================================
// エラー集計・安全なログ出力
// ==================================================

function recordFailure(
    result: AutoGenerationResult,
    failure: ClassifiedAutoGenerationError,
    stage: "RULE_EVALUATION" | "EXPENSE_GENERATION",
): void {
    switch (failure.category) {
        case "RETRYABLE_FAILURE":
            result.retryableFailures++;
            break;

        case "PERMANENT_FAILURE":
            result.permanentFailures++;
            break;

        default:
            result.unknownFailures++;
            break;
    }

    console.warn(
        JSON.stringify({
            event: "recurringExpenseAutoGenerationFailure",
            stage,
            category: failure.category,
            code: failure.code,
            targetDate: result.targetDate,
            scheduledTime: result.scheduledTime,
        }),
    );
}

// ==================================================
// 3. 定期支出の自動生成
// ==================================================

export async function runRecurringExpenseAutoGeneration(
    input: AutoGenerationInput,
): Promise<AutoGenerationResult> {
    validateInput(input);

    const {
        tables,
        targetDate,
        scheduledTime,
        autoGenerationStartDate,
    } = input;


    const result: AutoGenerationResult = {
        targetDate,
        scheduledTime,
        autoGenerationStartDate,

        scannedRules: 0,
        dueRules: 0,
        dueOccurrences: 0,

        completedOccurrences: 0,
        unauthorizedOccurrences: 0,
        conflictOccurrences: 0,
        failedOccurrences: 0,

        failedRules: 0,

        retryableFailures: 0,
        permanentFailures: 0,
        unknownFailures: 0,

        skippedChangedRules: 0,
        skippedInvalidTimestampRules: 0,
    };

    // 有効化日前はDynamoDBへのアクセスも行わない。
    if (targetDate < autoGenerationStartDate) {
        return result;
    }

    // 有効なルールをページ単位で順次取得する。
    for await (
        const rule of readActiveRecurringExpenseRules(
            tables.recurring,
        )
    ) {
        result.scannedRules++;

        let occurrences: ReturnType<
            typeof findRecurringExpenseDueDates
        >;

        try {
            occurrences = findRecurringExpenseDueDates({
                rule,
                targetDate,
                autoGenerationStartDate,
            });
        } catch {
            // 日付計算・定期支出設定の評価失敗。
            // 他の定期支出ルールの処理は継続する。
            result.failedRules++;

            recordFailure(
                result,
                {
                    category: "PERMANENT_FAILURE",
                    code: "RULE_EVALUATION_FAILED",
                },
                "RULE_EVALUATION",
            );

            continue;
        }

        if (occurrences.length === 0) {
            continue;
        }

        // 実行予定時点のルールか確認する。
        const scheduleCheck = checkRuleSchedule(
            rule,
            scheduledTime,
        );

        if (scheduleCheck !== "ELIGIBLE") {
            if (scheduleCheck === "INVALID_TIMESTAMPS") {
                result.skippedInvalidTimestampRules++;
            } else {
                result.skippedChangedRules++;
            }

            console.warn(
                JSON.stringify({
                    event: "recurringExpenseRuleSkipped",
                    reason: scheduleCheck,
                    targetDate,
                    scheduledTime,
                }),
            );

            continue;
        }

        result.dueRules++;
        result.dueOccurrences += occurrences.length;

        // 定期支出の作成者本人を認可する。
        const reauthorize = () =>
            requireAutoGenerationMembership(
                {
                    membership: tables.membership,
                    group: tables.group,
                },
                {
                    groupId: rule.groupId,
                    createdByUserId: rule.createdByUserId,
                },
            );

        // 同じ日に複数期間分が発生する場合にも対応する。
        for (const occurrence of occurrences) {
            try {
                const membership = await reauthorize();

                await generateRecurringExpense({
                    tables,
                    groupId: rule.groupId,
                    ruleId: rule.ruleId,

                    // 調整前の日付を共通生成処理に渡す。
                    periodDate: occurrence.nominalDate,

                    membership,
                    reauthorize,

                    autoGeneration: {
                        expectedRevision: rule.revision,
                        expectedCreatorUserId:
                            rule.createdByUserId,

                        targetDate,
                        scheduledTime,
                        expectedPeriod: occurrence.period,
                        autoGenerationStartDate,
                    },
                });


                result.completedOccurrences++;
            } catch (error) {
                const failure =
                    classifyAutoGenerationError(error);

                if (failure.category === "SKIPPED") {
                    result.unauthorizedOccurrences++;

                    console.warn(
                        JSON.stringify({
                            event: "recurringExpenseOccurrenceSkipped",
                            reason: failure.code,
                            targetDate,
                            scheduledTime,
                        }),
                    );
                } else if (failure.category === "CONFLICT") {
                    result.conflictOccurrences++;

                    console.warn(
                        JSON.stringify({
                            event: "recurringExpenseOccurrenceConflict",
                            reason: failure.code,
                            targetDate,
                            scheduledTime,
                        }),
                    );
                } else {
                    result.failedOccurrences++;

                    recordFailure(
                        result,
                        failure,
                        "EXPENSE_GENERATION",
                    );
                }
            }

        }
    }

    return result;
}
