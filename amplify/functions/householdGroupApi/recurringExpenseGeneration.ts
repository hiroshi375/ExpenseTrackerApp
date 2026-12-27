
import { randomUUID } from "node:crypto";
import {
    GetCommand,
    TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";

import type { Schema } from "../../data/resource";
import { dynamo } from "./dynamo";
import {
    activeMembershipConditions,
    normalizeExpenseDetails,
} from "./expenseWrite";
import { activeCategoryConditions } from "./groupCategories";
import {
    isRecurringDate,
    recurringToday,
    resolveRecurringDate,
} from "./recurringExpenseCalendar";
import {
    checkRuleSchedule,
    parseScheduledTimestamp,
} from "../recurringExpenseAutoGeneration/scheduleGuard";

export type RecurringExpenseTables = {
    group: string;
    membership: string;
    recurring: string;
    transaction: string;
    category: string;
};

export type RecurringExpenseRule =
    Schema["RecurringExpenseRule"]["type"] & {
        groupId: string;
        key: string;
        createdByUserId?: string;
        createdAt?: string;
        updatedByUserId?: string;
        updatedAt?: string;
    };

/**
 * 自動生成時にのみ使用する追加の安全制御。
 */
export type AutoGenerationGuard = {
    expectedRevision: number;
    expectedCreatorUserId: string;
    targetDate: string;
    scheduledTime: string;
    expectedPeriod: string;
    autoGenerationStartDate: string;
};

type GenerationMembership = {
    groupId: string;
    userId: string;
    role: string;
};

/**
 * 自動生成対象の設定が変更された場合などに使用する。
 */
export class AutoGenerationConflictError extends Error {
    constructor() {
        super(
            "Recurring expense auto generation conditions have changed.",
        );

        this.name = "AutoGenerationConflictError";
    }
}

type GenerationInput = {
    tables: RecurringExpenseTables;
    groupId: string;
    ruleId: string;
    periodDate: string;
    membership: GenerationMembership;
    reauthorize: () => Promise<GenerationMembership>;

    // 手動生成時は指定しない。
    autoGeneration?: AutoGenerationGuard;
};

/**
 * 定期支出の共通生成処理。
 *
 * 呼び出し元で認可済みのメンバー情報を受け取り、
 * 発生履歴と支出明細を一括登録する。
 *
 * 手動生成・自動生成で共通利用する。
 */
export async function generateRecurringExpense(
    input: GenerationInput,
): Promise<string> {
    const {
        tables,
        groupId,
        ruleId,
        periodDate,
        membership,
        reauthorize,
        autoGeneration,
    } = input;

    // 対象グループと認可済みメンバーの整合性を確認する。
    if (
        membership.groupId !== groupId ||
        !membership.userId ||
        (
            membership.role !== "OWNER" &&
            membership.role !== "ADMIN"
        )
    ) {
        throw new Error("Unauthorized.");
    }

    // 自動生成時の追加条件を確認する。
    if (autoGeneration) {
        const scheduledTimestamp =
            parseScheduledTimestamp(
                autoGeneration.scheduledTime,
            );

        if (
            scheduledTimestamp === undefined ||
            scheduledTimestamp > Date.now() ||
            recurringToday(scheduledTimestamp) !==
            autoGeneration.targetDate
        ) {
            throw new AutoGenerationConflictError();
        }
        if (
            !Number.isSafeInteger(
                autoGeneration.expectedRevision,
            ) ||
            autoGeneration.expectedRevision < 1 ||
            typeof autoGeneration.expectedCreatorUserId !== "string" ||
            !autoGeneration.expectedCreatorUserId.trim() ||
            autoGeneration.expectedCreatorUserId !==
            membership.userId ||
            !isRecurringDate(autoGeneration.targetDate) ||
            !isRecurringDate(
                autoGeneration.autoGenerationStartDate,
            ) ||
            autoGeneration.targetDate <
            autoGeneration.autoGenerationStartDate ||
            autoGeneration.targetDate > recurringToday() ||
            typeof autoGeneration.expectedPeriod !== "string" ||
            !autoGeneration.expectedPeriod.trim()
        ) {
            throw new AutoGenerationConflictError();
        }

    }

    const key = "rule:" + ruleId;

    // 強い整合性のある読み取りを使用する。
    const get = async (rowKey: string) =>
        (
            await dynamo.send(
                new GetCommand({
                    TableName: tables.recurring,
                    Key: {
                        groupId,
                        key: rowKey,
                    },
                    ConsistentRead: true,
                }),
            )
        ).Item;

    const rule = await get(key) as
        RecurringExpenseRule | undefined;

    // 停止中・存在しないルールは生成しない。
    if (!rule?.active) {
        throw new Error(
            "定期支出の設定が停止中、または見つかりません。",
        );
    }

    // 自動生成候補の取得後に設定が変更されていないか確認。
    if (autoGeneration) {
        if (
            rule.groupId !== groupId ||
            rule.key !== key ||
            rule.ruleId !== ruleId ||
            rule.revision !==
            autoGeneration.expectedRevision ||
            rule.createdByUserId !==
            autoGeneration.expectedCreatorUserId
        ) {
            throw new AutoGenerationConflictError();
        }
        if (
            checkRuleSchedule(
                rule,
                autoGeneration.scheduledTime,
            ) !== "ELIGIBLE"
        ) {
            throw new AutoGenerationConflictError();
        }
    }

    // 既存の日付計算仕様を使用する。
    const occurrence = resolveRecurringDate(
        rule,
        periodDate,
    );

    if (
        !occurrence ||
        occurrence.scheduledDate > recurringToday()
    ) {
        throw new Error("発生日を確認してください。");
    }

    // 自動生成対象日・対象期間を再確認する。
    if (autoGeneration) {
        if (
            occurrence.scheduledDate !==
            autoGeneration.targetDate ||
            occurrence.period !==
            autoGeneration.expectedPeriod ||
            occurrence.scheduledDate <
            autoGeneration.autoGenerationStartDate
        ) {
            throw new AutoGenerationConflictError();
        }
    }

    // 同一ルール・同一期間の発生履歴キー。
    const occurrenceKey =
        `occurrence:${ruleId}:${occurrence.period}`;

    // 発生済みの場合は既存の支出IDを返す。
    const previous = await get(occurrenceKey);

    if (typeof previous?.expenseId === "string") {
        return previous.expenseId;
    }

    const id = randomUUID();
    const now = new Date().toISOString();

    const details = normalizeExpenseDetails({
        title: rule.title,
        amount: rule.amount,
        storeName: rule.storeName,
        paymentMethod: rule.paymentMethod,
        transactionDate:
            occurrence.scheduledDate + "T00:00:00+09:00",
    });

    try {
        await dynamo.send(
            new TransactWriteCommand({
                TransactItems: [
                    // メンバーとグループの有効性を再確認。
                    ...activeMembershipConditions(
                        tables,
                        membership,
                    ),

                    // カテゴリの有効性を再確認。
                    ...activeCategoryConditions(
                        tables.category,
                        groupId,
                        [rule.categoryId],
                    ),

                    // 生成直前のルール変更・停止を検知。
                    {
                        ConditionCheck: {
                            TableName: tables.recurring,
                            Key: {
                                groupId,
                                key,
                            },
                            ConditionExpression: autoGeneration
                                ? "revision = :revision AND active = :enabled AND createdByUserId = :creator AND createdAt = :createdAt AND updatedAt = :updatedAt"
                                : "revision = :revision AND active = :enabled",

                            ExpressionAttributeValues: {
                                ":revision": rule.revision,
                                ":enabled": true,

                                ...(autoGeneration
                                    ? {
                                        ":creator":
                                            autoGeneration.expectedCreatorUserId,

                                        ":createdAt": rule.createdAt,
                                        ":updatedAt": rule.updatedAt,
                                    }
                                    : {}),
                            },
                        },
                    },

                    // 発生履歴の重複登録を防止。
                    {
                        Put: {
                            TableName: tables.recurring,
                            Item: {
                                groupId,
                                key: occurrenceKey,
                                expenseId: id,
                                ruleId,
                                ...occurrence,
                            },
                            ConditionExpression:
                                "attribute_not_exists(groupId)",
                        },
                    },

                    // 支出明細を登録。
                    {
                        Put: {
                            TableName: tables.transaction,
                            Item: {
                                id,
                                groupId,
                                userId: membership.userId,
                                createdByUserId:
                                    membership.userId,
                                type: "expense",
                                __typename: "Transaction",
                                createdAt: now,
                                updatedAt: now,
                                categoryId: rule.categoryId,
                                ...details,
                            },
                            ConditionExpression:
                                "attribute_not_exists(id)",
                        },
                    },
                ],
            }),
        );

        return id;
    } catch (error) {
        // 並行実行や応答消失による再送に対応する。
        const currentMembership = await reauthorize();

        if (
            currentMembership.groupId !== groupId ||
            currentMembership.userId !== membership.userId ||
            (
                currentMembership.role !== "OWNER" &&
                currentMembership.role !== "ADMIN"
            )
        ) {
            throw new Error("Unauthorized.");
        }


        const saved = await get(occurrenceKey);

        if (typeof saved?.expenseId === "string") {
            // 自動生成時は、復旧時にもルールの状態を確認する。
            if (autoGeneration) {
                const currentRule = await get(key) as
                    RecurringExpenseRule | undefined;

                if (
                    !currentRule ||
                    currentRule.active !== true ||
                    currentRule.groupId !== groupId ||
                    currentRule.key !== key ||
                    currentRule.ruleId !== ruleId ||
                    currentRule.revision !==
                    autoGeneration.expectedRevision ||
                    currentRule.createdByUserId !==
                    autoGeneration.expectedCreatorUserId
                ) {
                    throw new AutoGenerationConflictError();
                }

                if (
                    checkRuleSchedule(
                        currentRule,
                        autoGeneration.scheduledTime,
                    ) !== "ELIGIBLE"
                ) {
                    throw new AutoGenerationConflictError();
                }

                const currentOccurrence = resolveRecurringDate(
                    currentRule,
                    periodDate,
                );

                if (
                    !currentOccurrence ||
                    currentOccurrence.scheduledDate !==
                    autoGeneration.targetDate ||
                    currentOccurrence.period !==
                    autoGeneration.expectedPeriod ||
                    currentOccurrence.scheduledDate <
                    autoGeneration.autoGenerationStartDate
                ) {
                    throw new AutoGenerationConflictError();
                }
            }

            return saved.expenseId;
        }

        throw error;

    }
}
