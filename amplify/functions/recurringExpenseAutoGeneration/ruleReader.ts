import { ScanCommand } from "@aws-sdk/lib-dynamodb";

import type {
    ScanCommandInput,
} from "@aws-sdk/lib-dynamodb";

import { dynamo } from "../householdGroupApi/dynamo";

import type {
    RecurringExpenseRule,
} from "../householdGroupApi/recurringExpenseGeneration";

export type AutoGenerationRule =
    RecurringExpenseRule & {
        createdByUserId: string;
    };

const PAGE_SIZE = 100;

const validRuleId =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * 自動生成候補の基本情報を確認する。
 *
 * 日付・カテゴリ・メンバーの認可確認は
 * 後続処理で実施する。
 */
function isAutoGenerationRule(
    item: Record<string, unknown>,
): item is AutoGenerationRule {
    return (
        typeof item.groupId === "string" &&
        item.groupId.trim().length > 0 &&

        typeof item.ruleId === "string" &&
        validRuleId.test(item.ruleId) &&

        item.key === `rule:${item.ruleId}` &&

        item.active === true &&

        typeof item.revision === "number" &&
        Number.isSafeInteger(item.revision) &&
        item.revision >= 1 &&

        typeof item.createdByUserId === "string" &&
        item.createdByUserId.trim().length > 0
    );
}

/**
 * 有効な定期支出ルールを順次取得する。
 *
 * 発生履歴や停止済みルールは対象外とする。
 * DynamoDBへの書き込みは行わない。
 */
export async function* readActiveRecurringExpenseRules(
    tableName: string,
): AsyncGenerator<AutoGenerationRule> {
    if (
        typeof tableName !== "string" ||
        !tableName.trim()
    ) {
        throw new Error(
            "Recurring expense table name is required.",
        );
    }

    let cursor:
        ScanCommandInput["ExclusiveStartKey"];

    do {
        const page = await dynamo.send(
            new ScanCommand({
                TableName: tableName,

                FilterExpression:
                    "begins_with(#key, :prefix) AND #active = :enabled",

                ExpressionAttributeNames: {
                    "#key": "key",
                    "#active": "active",
                },

                ExpressionAttributeValues: {
                    ":prefix": "rule:",
                    ":enabled": true,
                },

                ConsistentRead: true,

                Limit: PAGE_SIZE,

                ExclusiveStartKey: cursor,
            }),
        );

        for (const item of page.Items ?? []) {
            if (!isAutoGenerationRule(item)) {
                console.warn(
                    JSON.stringify({
                        event:
                            "recurringExpenseRuleSkipped",
                        reason:
                            "INVALID_RULE_OR_MISSING_CREATOR",
                    }),
                );

                continue;
            }

            yield item;
        }

        cursor = page.LastEvaluatedKey;

        // 空のページでも続きがあれば取得する。
    } while (
        cursor &&
        Object.keys(cursor).length > 0
    );
}
