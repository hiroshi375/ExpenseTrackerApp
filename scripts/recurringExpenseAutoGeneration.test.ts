import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";

import {
    GetCommand,
    ScanCommand,
    TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";

import { dynamo } from
    "../amplify/functions/householdGroupApi/dynamo";

import { handler as lambdaHandler } from
    "../amplify/functions/recurringExpenseAutoGeneration/handler";

import { generateRecurringExpense } from
    "../amplify/functions/householdGroupApi/recurringExpenseGeneration";

/**
* 既存テスト用のLambda実行関数。
*
* 自動生成が無効状態の場合はテストを失敗させる。
* 正常な生成結果のみを既存テストへ返す。
*/
async function handler(
    ...args: Parameters<typeof lambdaHandler>
) {
    const result = await lambdaHandler(...args);

    if (!("completedOccurrences" in result)) {
        assert.fail(
            "Auto generation unexpectedly disabled.",
        );
    }

    return result;
}
// ==================================================
// 1. テスト用データ
// ==================================================

type Item = Record<string, unknown>;

const tables = {
    group: "mock-group",
    membership: "mock-membership",
    recurring: "mock-recurring",
    transaction: "mock-transaction",
    category: "mock-category",
};

const groupId = "test-group";
const userId = "test-owner";
const categoryId = "test-category";

const ruleId = "11111111-1111-4111-8111-111111111111";
const secondRuleId = "22222222-2222-4222-8222-222222222222";

const baseRule = {
    groupId,
    key: `rule:${ruleId}`,
    ruleId,
    revision: 1,
    active: true,
    createdByUserId: userId,
    createdAt: "2025-12-01T00:00:00.000Z",
    updatedAt: "2025-12-01T00:00:00.000Z",
    title: "テスト定期支出",
    amount: 5000,
    storeName: "テスト店舗",
    paymentMethod: "現金",
    categoryId,
    startDate: "2026-01-20",
    frequency: "MONTHLY",
    adjustment: "FIXED",
    holidays: [],
};

const event = {
    scheduledTime: "2026-01-19T15:10:00Z",
};

function makeRule(
    id: string,
    overrides: Item = {},
): Item {
    return {
        ...baseRule,
        ruleId: id,
        key: `rule:${id}`,
        ...overrides,
    };
}

function rowKey(group: unknown, key: unknown): string {
    return JSON.stringify([group, key]);
}

// ==================================================
// 2. 環境変数・DynamoDBの模擬処理
// ==================================================

function setup(
    t: TestContext,
    rules: Item[] = [{ ...baseRule }],
) {
    const environment = {
        HOUSEHOLD_GROUP_TABLE_NAME: tables.group,
        GROUP_MEMBER_TABLE_NAME: tables.membership,
        RECURRING_EXPENSE_TABLE_NAME: tables.recurring,
        TRANSACTION_TABLE_NAME: tables.transaction,
        CATEGORY_TABLE_NAME: tables.category,
        AUTO_GENERATION_START_DATE: "2026-01-01",
        AUTO_GENERATION_ENABLED: "true",
    };

    const previousEnvironment = new Map<
        string,
        string | undefined
    >();

    for (const [name, value] of Object.entries(environment)) {
        previousEnvironment.set(name, process.env[name]);
        process.env[name] = value;
    }

    t.after(() => {
        for (const [name, value] of previousEnvironment) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
    });

    const rows = new Map<string, Item>();
    const expenses = new Map<string, Item>();

    for (const rule of rules) {
        rows.set(rowKey(rule.groupId, rule.key), { ...rule });
    }

    const membership: Item = {
        groupId,
        userId,
        role: "OWNER",
        status: "ACTIVE",
    };

    const group: Item = {
        groupId,
        status: "ACTIVE",
    };

    const category: Item = {
        id: categoryId,
        groupId,
        status: "ACTIVE",
    };

    const memberships = new Map([[rowKey(groupId, userId), membership]]);
    const groups = new Map([[groupId, group]]);
    const categories = new Map([[categoryId, category]]);

    const state = {
        scans: 0,
        reads: 0,
        writes: 0,
        failScan: false,
        failScanAt: 0,
        scanError: undefined as Error | undefined,
        loseResponse: false,
        pageSize: 100,
        rejectRuleId: "",
        rejectWriteError: undefined as Error | undefined,
        beforeWrite: undefined as (() => void) | undefined,
        beforeRuleRead: undefined as (() => void) | undefined,
    };

    const logs: Item[] = [];

    t.mock.method(console, "info", (message: string) => {
        logs.push(JSON.parse(message) as Item);
    });

    t.mock.method(console, "warn", (message: string) => {
        logs.push(JSON.parse(message) as Item);
    });

    t.mock.method(
        dynamo,
        "send",
        async (command: unknown) => {
            // ------------------------------------------
            // Scan：定期支出ルールの取得
            // ------------------------------------------
            if (command instanceof ScanCommand) {
                state.scans++;

                assert.equal(
                    command.input.TableName,
                    tables.recurring,
                );

                assert.equal(
                    command.input.ConsistentRead,
                    true,
                );

                assert.equal(
                    command.input.FilterExpression,
                    "begins_with(#key, :prefix) AND #active = :enabled",
                );

                if (state.failScan || state.scans === state.failScanAt) {
                    throw state.scanError ??
                    new Error("Mock scan failure");
                }

                const candidates = [...rows.values()]
                    .sort((a, b) =>
                        rowKey(a.groupId, a.key).localeCompare(
                            rowKey(b.groupId, b.key),
                        ),
                    );

                const cursor =
                    command.input.ExclusiveStartKey;

                const start = cursor
                    ? candidates.findIndex((item) =>
                        item.groupId === cursor.groupId &&
                        item.key === cursor.key,
                    ) + 1
                    : 0;

                const page = candidates.slice(
                    start,
                    start + Math.min(state.pageSize, command.input.Limit ?? 100),
                );

                const last = page[page.length - 1];

                return {
                    Items: page.filter((item) =>
                        String(item.key).startsWith("rule:") && item.active === true,
                    ).map((item) => ({ ...item })),
                    LastEvaluatedKey:
                        last &&
                            start + page.length < candidates.length
                            ? {
                                groupId: last.groupId,
                                key: last.key,
                            }
                            : undefined,
                };
            }

            // ------------------------------------------
            // Get：認可・ルール・発生履歴の取得
            // ------------------------------------------
            if (command instanceof GetCommand) {
                state.reads++;

                assert.equal(
                    command.input.ConsistentRead,
                    true,
                );

                const key = command.input.Key ?? {};

                let item: Item | undefined;

                switch (command.input.TableName) {
                    case tables.membership:
                        item = memberships.get(rowKey(key.groupId, key.userId));
                        break;

                    case tables.group:
                        item = groups.get(String(key.groupId));
                        break;

                    case tables.recurring:
                        if (String(key.key).startsWith("rule:")) {
                            state.beforeRuleRead?.();
                        }

                        item = rows.get(
                            rowKey(key.groupId, key.key),
                        );
                        break;

                    default:
                        throw new Error(
                            "Unexpected Get table blocked",
                        );
                }

                return {
                    Item: item ? { ...item } : undefined,
                };
            }

            // ------------------------------------------
            // TransactWrite：条件確認と一括登録
            // ------------------------------------------
            if (command instanceof TransactWriteCommand) {
                state.writes++;

                state.beforeWrite?.();

                const items =
                    command.input.TransactItems ?? [];

                const membershipCheck = items.find(
                    (item) =>
                        item.ConditionCheck?.TableName ===
                        tables.membership,
                )?.ConditionCheck;

                const groupCheck = items.find(
                    (item) =>
                        item.ConditionCheck?.TableName ===
                        tables.group,
                )?.ConditionCheck;

                const categoryCheck = items.find(
                    (item) =>
                        item.ConditionCheck?.TableName ===
                        tables.category,
                )?.ConditionCheck;

                const ruleCheck = items.find(
                    (item) =>
                        item.ConditionCheck?.TableName ===
                        tables.recurring,
                )?.ConditionCheck;

                assert.ok(membershipCheck);
                assert.ok(groupCheck);
                assert.ok(categoryCheck);
                assert.ok(ruleCheck);

                assert.equal(membershipCheck.ConditionExpression,
                    "#status = :active AND #role = :role");
                assert.deepEqual(membershipCheck.ExpressionAttributeNames,
                    { "#status": "status", "#role": "role" });
                assert.equal(groupCheck.ConditionExpression, "#status = :active");
                assert.deepEqual(groupCheck.ExpressionAttributeNames, { "#status": "status" });
                assert.equal(categoryCheck.ConditionExpression, "groupId = :groupId AND #status = :active");
                assert.deepEqual(categoryCheck.ExpressionAttributeNames, { "#status": "status" });
                const currentMember = memberships.get(rowKey(membershipCheck.Key?.groupId, membershipCheck.Key?.userId));
                const currentGroup = groups.get(String(groupCheck.Key?.groupId));
                const currentCategory = categories.get(String(categoryCheck.Key?.id));
                if (!currentMember || currentMember.status !== membershipCheck.ExpressionAttributeValues?.[":active"] ||
                    currentMember.role !== membershipCheck.ExpressionAttributeValues?.[":role"]) {
                    throw new Error("Mock membership condition failed");
                }
                if (!currentGroup || currentGroup.status !== groupCheck.ExpressionAttributeValues?.[":active"]) {
                    throw new Error("Mock group condition failed");
                }
                if (!currentCategory || currentCategory.status !== categoryCheck.ExpressionAttributeValues?.[":active"] ||
                    currentCategory.groupId !== categoryCheck.ExpressionAttributeValues?.[":groupId"]) {
                    throw new Error("Mock category condition failed");
                }

                const currentRule = rows.get(
                    rowKey(
                        ruleCheck.Key?.groupId,
                        ruleCheck.Key?.key,
                    ),
                );

                if (
                    !currentRule ||
                    currentRule.active !== true ||
                    currentRule.revision !==
                    ruleCheck.ExpressionAttributeValues?.[
                    ":revision"
                    ]
                ) {
                    throw new Error(
                        "Mock rule revision conflict",
                    );
                }

                if (
                    ruleCheck.ConditionExpression?.includes(
                        "createdByUserId = :creator",
                    ) &&
                    currentRule.createdByUserId !==
                    ruleCheck.ExpressionAttributeValues?.[
                    ":creator"
                    ]
                ) {
                    throw new Error(
                        "Mock rule creator conflict",
                    );
                }

                const ruleValues = ruleCheck.ExpressionAttributeValues ?? {};
                const auto = Object.prototype.hasOwnProperty.call(ruleValues, ":creator");
                assert.equal(ruleCheck.ConditionExpression, auto
                    ? "revision = :revision AND active = :enabled AND createdByUserId = :creator AND createdAt = :createdAt AND updatedAt = :updatedAt"
                    : "revision = :revision AND active = :enabled");
                if (auto && (currentRule.createdAt !== ruleValues[":createdAt"] ||
                    currentRule.updatedAt !== ruleValues[":updatedAt"])) {
                    throw new Error("Mock rule timestamp conflict");
                }

                if (
                    currentRule.ruleId === state.rejectRuleId
                ) {
                    throw state.rejectWriteError ??
                    new Error(
                        "Mock individual write failure",
                    );
                }

                const occurrencePut = items.find(
                    (item) =>
                        item.Put?.TableName === tables.recurring,
                )?.Put;

                const expensePut = items.find(
                    (item) =>
                        item.Put?.TableName === tables.transaction,
                )?.Put;

                assert.ok(occurrencePut?.Item);
                assert.ok(expensePut?.Item);

                assert.equal(
                    occurrencePut.ConditionExpression,
                    "attribute_not_exists(groupId)",
                );

                assert.equal(
                    expensePut.ConditionExpression,
                    "attribute_not_exists(id)",
                );

                const occurrence = occurrencePut.Item;
                const expense = expensePut.Item;

                const key = rowKey(
                    occurrence.groupId,
                    occurrence.key,
                );

                const id = String(expense.id);

                if (rows.has(key) || expenses.has(id)) {
                    throw new Error("Mock duplicate occurrence");
                }

                // すべての条件確認後に一括登録する。
                rows.set(key, { ...occurrence });
                expenses.set(id, { ...expense });

                if (state.loseResponse) {
                    throw new Error("Mock response lost");
                }

                return {};
            }

            // 想定外のAWS操作を禁止する。
            throw new Error("Unexpected AWS command blocked");
        },
    );

    function occurrences(): Item[] {
        return [...rows.values()].filter((item) =>
            String(item.key).startsWith("occurrence:"),
        );
    }

    function updateRule(
        id: string,
        changes: Item,
    ): void {
        const key = rowKey(groupId, `rule:${id}`);
        const current = rows.get(key);

        assert.ok(current);

        rows.set(key, {
            ...current,
            ...changes,
        });
    }

    return {
        rows,
        expenses,
        memberships,
        groups,
        categories,
        membership,
        group,
        category,
        state,
        logs,
        occurrences,
        updateRule,
    };
}

// ==================================================
// 3. 正常系
// ==================================================

test("01 OWNERによる正常な自動生成", async (t) => {
    const db = setup(t);

    const result = await handler(event);

    assert.equal(result.completedOccurrences, 1);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.occurrences().length, 1);

    const expense = [...db.expenses.values()][0];

    assert.equal(expense.userId, userId);
    assert.equal(expense.createdByUserId, userId);
    assert.equal(expense.groupId, groupId);
    assert.equal(expense.amount, 5000);
});

test("02 ADMINによる正常な自動生成", async (t) => {
    const db = setup(t);
    db.membership.role = "ADMIN";

    const result = await handler(event);

    assert.equal(result.completedOccurrences, 1);
    assert.equal(db.expenses.size, 1);
});

test("03 複数ルールの自動生成", async (t) => {
    const db = setup(t, [
        makeRule(ruleId),
        makeRule(secondRuleId, { amount: 3000 }),
    ]);

    const result = await handler(event);

    assert.equal(result.dueRules, 2);
    assert.equal(result.completedOccurrences, 2);
    assert.equal(db.expenses.size, 2);
});

test("04 複数ページのルール取得", async (t) => {
    const db = setup(t, [
        makeRule(ruleId),
        makeRule(secondRuleId),
    ]);

    db.state.pageSize = 1;

    const result = await handler(event);

    assert.equal(db.state.scans, 2);
    assert.equal(result.scannedRules, 2);
    assert.equal(db.expenses.size, 2);
});

test("05 同日に複数期間分を生成", async (t) => {
    const db = setup(t, [
        makeRule(ruleId, {
            startDate: "2026-01-04",
            frequency: "WEEKLY",
            adjustment: "NEXT",
            holidays: [
                "2026-01-05",
                "2026-01-06",
                "2026-01-07",
                "2026-01-08",
                "2026-01-09",
            ],
        }),
    ]);

    const result = await handler({
        scheduledTime: "2026-01-12T15:10:00Z",
    });

    assert.equal(result.dueRules, 1);
    assert.equal(result.completedOccurrences, 2);
    assert.equal(db.expenses.size, 2);
    assert.equal(db.occurrences().length, 2);
});

test("06 対象ルールが0件の場合", async (t) => {
    const db = setup(t, []);

    const result = await handler(event);

    assert.equal(result.scannedRules, 0);
    assert.equal(result.completedOccurrences, 0);
    assert.equal(db.state.writes, 0);
});

// ==================================================
// 4. 日付・実行制御
// ==================================================

test("07 日本時間への日付変換", async (t) => {
    const db = setup(t);

    const result = await handler(event);

    assert.equal(result.targetDate, "2026-01-20");
    assert.equal(
        db.occurrences()[0].scheduledDate,
        "2026-01-20",
    );

    assert.equal(
        [...db.expenses.values()][0].transactionDate,
        "2026-01-19T15:00:00.000Z",
    );
});

test("08 遅延再実行でも当初の対象日を維持", async (t) => {
    const db = setup(t);

    // 現在時刻ではなく過去の予定日時を使用する。
    const result = await handler(event);

    assert.equal(result.targetDate, "2026-01-20");
    assert.equal(db.expenses.size, 1);

    const retry = await handler(event);

    assert.equal(retry.targetDate, "2026-01-20");
    assert.equal(db.expenses.size, 1);
    assert.equal(db.state.writes, 1);
});

test("09 前月への前倒し生成", async (t) => {
    const db = setup(t, [
        makeRule(ruleId, {
            startDate: "2026-02-01",
            adjustment: "PREVIOUS",
        }),
    ]);

    const result = await handler({
        scheduledTime: "2026-01-29T15:10:00Z",
    });

    assert.equal(result.completedOccurrences, 1);
    assert.equal(
        db.occurrences()[0].period,
        "2026-02",
    );
    assert.equal(
        db.occurrences()[0].scheduledDate,
        "2026-01-30",
    );
});

test("10 翌月への後ろ倒し生成", async (t) => {
    const db = setup(t, [
        makeRule(ruleId, {
            startDate: "2026-01-31",
            adjustment: "NEXT",
        }),
    ]);

    const result = await handler({
        scheduledTime: "2026-02-01T15:10:00Z",
    });

    assert.equal(result.completedOccurrences, 1);
    assert.equal(
        db.occurrences()[0].period,
        "2026-01",
    );
    assert.equal(
        db.occurrences()[0].scheduledDate,
        "2026-02-02",
    );
});

test("11 有効化日前はAWSアクセスを行わない", async (t) => {
    const db = setup(t);

    process.env.AUTO_GENERATION_START_DATE =
        "2026-01-21";

    const result = await handler(event);

    assert.equal(result.completedOccurrences, 0);
    assert.equal(db.state.scans, 0);
    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("12 有効化日当日の自動生成", async (t) => {
    const db = setup(t);

    process.env.AUTO_GENERATION_START_DATE =
        "2026-01-20";

    const result = await handler(event);

    assert.equal(result.completedOccurrences, 1);
    assert.equal(db.expenses.size, 1);
});

test("13 未来の実行予定日時を拒否", async (t) => {
    const db = setup(t);

    await assert.rejects(
        handler({
            scheduledTime: new Date(
                Date.now() + 86400000,
            ).toISOString(),
        }),
        /Invalid auto generation scheduled time/,
    );

    assert.equal(db.state.scans, 0);
});

test("14 不正な実行イベントを拒否", async (t) => {
    const db = setup(t);

    for (const invalid of [
        undefined,
        null,
        {},
        { scheduledTime: 123 },
        { scheduledTime: "2026-02-30T00:00:00Z" },
        { scheduledTime: "invalid" },
    ]) {
        await assert.rejects(handler(invalid));
    }

    assert.equal(db.state.scans, 0);
    assert.equal(db.state.writes, 0);
});

// ==================================================
// 5. 認可・安全性
// ==================================================

test("15 MEMBERへの権限変更時は除外", async (t) => {
    const db = setup(t);
    db.membership.role = "MEMBER";

    const result = await handler(event);

    assert.equal(result.unauthorizedOccurrences, 1);
    assert.equal(db.state.writes, 0);
});

test("16 APPROVERへの権限変更時は除外", async (t) => {
    const db = setup(t);
    db.membership.role = "APPROVER";

    const result = await handler(event);

    assert.equal(result.unauthorizedOccurrences, 1);
    assert.equal(db.expenses.size, 0);
});

test("17 作成者不明のルールは除外", async (t) => {
    const db = setup(t, [
        makeRule(ruleId, {
            createdByUserId: undefined,
        }),
    ]);

    const result = await handler(event);

    assert.equal(result.scannedRules, 0);
    assert.equal(db.state.writes, 0);

    assert.ok(db.logs.some(
        (log) =>
            log.reason === "INVALID_RULE_OR_MISSING_CREATOR",
    ));
});

test("18 無効な家計グループは除外", async (t) => {
    const db = setup(t);
    db.group.status = "INACTIVE";

    const result = await handler(event);

    assert.equal(result.unauthorizedOccurrences, 1);
    assert.equal(db.expenses.size, 0);
});

test("19 停止済みルールは除外", async (t) => {
    const db = setup(t, [
        makeRule(ruleId, { active: false }),
    ]);

    const result = await handler(event);

    assert.equal(result.scannedRules, 0);
    assert.equal(db.state.writes, 0);
});

test("20 無効なカテゴリへの登録を防止", async (t) => {
    const db = setup(t);
    db.category.status = "INACTIVE";

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    assert.equal(db.expenses.size, 0);
    assert.equal(db.occurrences().length, 0);
});

// ==================================================
// 6. 二重登録・競合制御
// ==================================================

test("21 同一イベントの再実行", async (t) => {
    const db = setup(t);

    await handler(event);
    await handler(event);

    assert.equal(db.expenses.size, 1);
    assert.equal(db.occurrences().length, 1);
    assert.equal(db.state.writes, 1);
});

test("22 手動生成済み明細の二重登録防止", async (t) => {
    const db = setup(t);

    const membership = {
        groupId,
        userId,
        role: "OWNER",
    };

    const id = await generateRecurringExpense({
        tables,
        groupId,
        ruleId,
        periodDate: "2026-01-20",
        membership,
        reauthorize: async () => membership,
    });

    const result = await handler(event);

    assert.equal(result.completedOccurrences, 1);
    assert.equal(db.expenses.size, 1);
    assert.ok(db.expenses.has(id));
    assert.equal(db.state.writes, 1);
});

test("23 自動生成の並行実行", async (t) => {
    const db = setup(t);

    const results = await Promise.all([
        handler(event),
        handler(event),
    ]);

    assert.equal(db.expenses.size, 1);
    assert.equal(db.occurrences().length, 1);

    for (const result of results) {
        assert.equal(result.completedOccurrences, 1);
    }
});

test("24 登録直前のルール変更", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.updateRule(ruleId, { revision: 2 });
    };

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    assert.equal(db.expenses.size, 0);
    assert.equal(db.occurrences().length, 0);
});

test("25 登録成功後の応答消失・再実行", async (t) => {
    const db = setup(t);
    db.state.loseResponse = true;

    const result = await handler(event);

    assert.equal(result.completedOccurrences, 1);

    db.state.loseResponse = false;

    await handler(event);

    assert.equal(db.expenses.size, 1);
    assert.equal(db.occurrences().length, 1);
    assert.equal(db.state.writes, 1);
});

// ==================================================
// 7. 異常系・継続処理
// ==================================================

test("26 環境変数の設定漏れ", async (t) => {
    const db = setup(t);

    delete process.env.RECURRING_EXPENSE_TABLE_NAME;

    await assert.rejects(
        handler(event),
        /Required environment variable is missing/,
    );

    assert.equal(db.state.scans, 0);

    const failure = db.logs.find(
        (log) => log.status === "FAILED",
    );

    assert.ok(failure);

    assert.equal(
        failure.stage,
        "CONFIGURATION",
    );

    assert.equal(
        failure.errorCategory,
        "PERMANENT_FAILURE",
    );

    assert.equal(
        failure.errorCode,
        "MISSING_ENVIRONMENT_VARIABLE",
    );
});

test("27 ルール取得処理の通信障害", async (t) => {
    const db = setup(t);
    db.state.failScan = true;

    await assert.rejects(
        handler(event),
        {
            message:
                "Recurring expense auto generation failed.",
        },
    );

    assert.equal(db.expenses.size, 0);

    const failure = db.logs.find(
        (log) => log.status === "FAILED",
    );

    assert.ok(failure);

    assert.equal(
        failure.stage,
        "AUTO_GENERATION",
    );

    assert.equal(
        failure.errorCategory,
        "UNKNOWN_FAILURE",
    );

    assert.equal(
        failure.errorCode,
        "UNCLASSIFIED_ERROR",
    );

    assert.ok(
        !JSON.stringify(db.logs).includes(
            "Mock scan failure",
        ),
    );
});

test("28 不正なルールが存在しても継続", async (t) => {
    const db = setup(t, [
        makeRule(ruleId, {
            startDate: "invalid",
        }),
        makeRule(secondRuleId),
    ]);

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    assert.equal(db.expenses.size, 1);

    const summary = db.logs.find(
        (log) => log.status === "PARTIAL_FAILURE",
    );

    assert.ok(summary);
    assert.equal(summary.failedRules, 1);
    assert.equal(summary.completedOccurrences, 1);
});

test("29 個別の登録失敗時も後続処理を継続", async (t) => {
    const db = setup(t, [
        makeRule(ruleId),
        makeRule(secondRuleId),
    ]);

    db.state.rejectRuleId = ruleId;

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    assert.equal(db.expenses.size, 1);

    const summary = db.logs.find(
        (log) => log.status === "PARTIAL_FAILURE",
    );

    assert.ok(summary);
    assert.equal(summary.failedOccurrences, 1);
    assert.equal(summary.completedOccurrences, 1);

    // 障害解消後に同一イベントを再実行する。
    db.state.rejectRuleId = "";

    await handler(event);

    assert.equal(db.expenses.size, 2);
    assert.equal(db.occurrences().length, 2);
});

test("30 競合の集計・異常終了判定", async (t) => {
    const db = setup(t);

    // Scan後、共通生成処理のルール取得前に変更する。
    db.state.beforeRuleRead = () => {
        db.updateRule(ruleId, { revision: 2 });
    };

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    const summary = db.logs.find(
        (log) => log.status === "PARTIAL_FAILURE",
    );

    assert.ok(summary);
    assert.equal(summary.conflictOccurrences, 1);
    assert.equal(summary.completedOccurrences, 0);
    assert.equal(db.state.writes, 0);
    assert.equal(db.expenses.size, 0);
});


// ==================================================
// 遅延再実行時の安全性
// ==================================================

test("31 実行予定日時より後に更新されたルールを除外", async (t) => {
    const db = setup(t);

    db.updateRule(ruleId, {
        revision: 2,
        amount: 8000,
        updatedAt: "2026-01-19T23:00:00.000Z",
    });

    const result = await handler(event);

    assert.equal(result.skippedChangedRules, 1);
    assert.equal(result.completedOccurrences, 0);
    assert.equal(result.failedOccurrences, 0);
    assert.equal(db.state.writes, 0);
    assert.equal(db.expenses.size, 0);
    assert.equal(db.occurrences().length, 0);
});

test("32 実行予定日時より後に作成されたルールを除外", async (t) => {
    const db = setup(t);

    db.updateRule(ruleId, {
        createdAt: "2026-01-19T23:00:00.000Z",
        updatedAt: "2026-01-19T23:00:00.000Z",
    });

    const result = await handler(event);

    assert.equal(result.skippedChangedRules, 1);
    assert.equal(result.completedOccurrences, 0);
    assert.equal(result.failedOccurrences, 0);
    assert.equal(db.state.writes, 0);
    assert.equal(db.expenses.size, 0);
    assert.equal(db.occurrences().length, 0);
});

test("33 日時情報が欠落したルールを除外", async (t) => {
    const db = setup(t);

    db.updateRule(ruleId, {
        createdAt: undefined,
        updatedAt: undefined,
    });

    const result = await handler(event);

    assert.equal(
        result.skippedInvalidTimestampRules,
        1,
    );
    assert.equal(result.completedOccurrences, 0);
    assert.equal(result.failedOccurrences, 0);
    assert.equal(db.state.writes, 0);
    assert.equal(db.expenses.size, 0);
    assert.equal(db.occurrences().length, 0);
});


// ==================================================
// エラー分類・集計・ログ出力
// ==================================================

test("34 正常終了時の障害件数はすべて0", async (t) => {
    setup(t);

    const result = await handler(event);

    assert.equal(result.retryableFailures, 0);
    assert.equal(result.permanentFailures, 0);
    assert.equal(result.unknownFailures, 0);
});

test("35 一時的な通信障害を集計する", async (t) => {
    const db = setup(t);

    db.state.rejectRuleId = ruleId;
    db.state.rejectWriteError = Object.assign(
        new Error("Mock network failure"),
        { name: "TimeoutError" },
    );

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    const summary = db.logs.find(
        (log) => log.status === "PARTIAL_FAILURE",
    );

    assert.ok(summary);
    assert.equal(summary.failedOccurrences, 1);
    assert.equal(summary.retryableFailures, 1);
    assert.equal(summary.permanentFailures, 0);
    assert.equal(summary.unknownFailures, 0);
    assert.equal(db.expenses.size, 0);

    assert.ok(db.logs.some(
        (log) =>
            log.code === "NETWORK_FAILURE" &&
            log.category === "RETRYABLE_FAILURE",
    ));
});

test("36 AWS権限不足を恒久的な障害として集計する", async (t) => {
    const db = setup(t);

    db.state.rejectRuleId = ruleId;
    db.state.rejectWriteError = Object.assign(
        new Error("Mock access denied"),
        { name: "AccessDeniedException" },
    );

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    const summary = db.logs.find(
        (log) => log.status === "PARTIAL_FAILURE",
    );

    assert.ok(summary);
    assert.equal(summary.failedOccurrences, 1);
    assert.equal(summary.retryableFailures, 0);
    assert.equal(summary.permanentFailures, 1);
    assert.equal(summary.unknownFailures, 0);

    assert.ok(db.logs.some(
        (log) =>
            log.code === "AWS_ACCESS_DENIED" &&
            log.category === "PERMANENT_FAILURE",
    ));
});

test("37 原因不明の障害を独立して集計する", async (t) => {
    const db = setup(t);

    db.state.rejectRuleId = ruleId;

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    const summary = db.logs.find(
        (log) => log.status === "PARTIAL_FAILURE",
    );

    assert.ok(summary);
    assert.equal(summary.failedOccurrences, 1);
    assert.equal(summary.retryableFailures, 0);
    assert.equal(summary.permanentFailures, 0);
    assert.equal(summary.unknownFailures, 1);
});

test("38 ルール評価失敗を集計して後続処理を継続する", async (t) => {
    const db = setup(t, [
        makeRule(ruleId, {
            startDate: "invalid",
        }),
        makeRule(secondRuleId),
    ]);

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    const summary = db.logs.find(
        (log) => log.status === "PARTIAL_FAILURE",
    );

    assert.ok(summary);
    assert.equal(summary.failedRules, 1);
    assert.equal(summary.failedOccurrences, 0);
    assert.equal(summary.permanentFailures, 1);
    assert.equal(summary.completedOccurrences, 1);
    assert.equal(db.expenses.size, 1);

    assert.ok(db.logs.some(
        (log) =>
            log.code === "RULE_EVALUATION_FAILED" &&
            log.stage === "RULE_EVALUATION",
    ));
});

test("39 認可不成立を障害件数に含めない", async (t) => {
    const db = setup(t);

    db.membership.role = "MEMBER";

    const result = await handler(event);

    assert.equal(result.unauthorizedOccurrences, 1);
    assert.equal(result.failedOccurrences, 0);
    assert.equal(result.retryableFailures, 0);
    assert.equal(result.permanentFailures, 0);
    assert.equal(result.unknownFailures, 0);

    assert.ok(db.logs.some(
        (log) =>
            log.event ===
            "recurringExpenseOccurrenceSkipped" &&
            log.reason === "AUTHORIZATION_REJECTED",
    ));
});

test("40 障害ログに機密情報を出力しない", async (t) => {
    const db = setup(t);

    const secret = "PRIVATE_TEST_INFORMATION";

    db.state.rejectRuleId = ruleId;
    db.state.rejectWriteError = Object.assign(
        new Error(secret),
        {
            name: "AccessDeniedException",
            userId: secret,
            groupId: secret,
            token: secret,
        },
    );

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    assert.ok(
        !JSON.stringify(db.logs).includes(secret),
    );

    assert.ok(db.logs.some(
        (log) =>
            log.code === "AWS_ACCESS_DENIED",
    ));
});


// ==================================================
// Lambda実行ログの検証用共通関数
// ==================================================

function executionLogs(logs: Item[]): Item[] {
    return logs.filter(
        (log) =>
            log.event ===
            "recurringExpenseAutoGeneration",
    );
}

function assertExecutionLogs(
    logs: Item[],
    expectedStatus:
        | "COMPLETED"
        | "PARTIAL_FAILURE"
        | "FAILED"
        | "DISABLED",
) {
    const entries = executionLogs(logs);

    assert.equal(entries.length, 2);

    assert.equal(
        entries[0].status,
        "STARTED",
    );

    assert.equal(
        entries[1].status,
        expectedStatus,
    );

    return {
        started: entries[0],
        finished: entries[1],
    };
}

function assertExecutionTiming(
    started: Item,
    finished: Item,
): void {
    assert.equal(
        typeof started.startedAt,
        "string",
    );

    assert.equal(
        typeof finished.finishedAt,
        "string",
    );

    assert.equal(
        started.startedAt,
        finished.startedAt,
    );

    const start = Date.parse(
        String(started.startedAt),
    );

    const end = Date.parse(
        String(finished.finishedAt),
    );

    assert.ok(Number.isFinite(start));
    assert.ok(Number.isFinite(end));

    assert.equal(
        new Date(start).toISOString(),
        started.startedAt,
    );

    assert.equal(
        new Date(end).toISOString(),
        finished.finishedAt,
    );

    assert.ok(end >= start);

    assert.equal(
        finished.durationMs,
        end - start,
    );
}


// ==================================================
// Lambda開始・終了ログ
// ==================================================

test("41 正常終了ログの件数・出力順序", async (t) => {
    const db = setup(t);

    const result = await handler(event);

    const { finished } = assertExecutionLogs(
        db.logs,
        "COMPLETED",
    );

    assert.equal(
        finished.completedOccurrences,
        result.completedOccurrences,
    );

    assert.equal(
        finished.targetDate,
        "2026-01-20",
    );

    assert.equal(
        finished.scheduledTime,
        "2026-01-19T15:10:00.000Z",
    );
});

test("42 LambdaリクエストIDの引き継ぎ", async (t) => {
    const db = setup(t);

    const requestId = "test-request-42";

    await handler(event, {
        awsRequestId: requestId,
    });

    const { started, finished } =
        assertExecutionLogs(
            db.logs,
            "COMPLETED",
        );

    assert.equal(started.requestId, requestId);
    assert.equal(finished.requestId, requestId);
});

test("43 開始・終了日時と処理時間の整合性", async (t) => {
    const db = setup(t);

    await handler(event);

    const { started, finished } =
        assertExecutionLogs(
            db.logs,
            "COMPLETED",
        );

    assertExecutionTiming(started, finished);
});

test("44 リクエストIDを省略した場合", async (t) => {
    const db = setup(t);

    await handler(event);

    const { started, finished } =
        assertExecutionLogs(
            db.logs,
            "COMPLETED",
        );

    assert.equal(started.requestId, null);
    assert.equal(finished.requestId, null);
});

test("45 一部失敗時の終了ログ重複防止", async (t) => {
    const db = setup(t, [
        makeRule(ruleId),
        makeRule(secondRuleId),
    ]);

    db.state.rejectRuleId = ruleId;

    await assert.rejects(
        handler(event, {
            awsRequestId: "test-request-45",
        }),
        /partially failed/,
    );

    const { started, finished } =
        assertExecutionLogs(
            db.logs,
            "PARTIAL_FAILURE",
        );

    assert.equal(
        finished.requestId,
        "test-request-45",
    );

    assert.equal(
        finished.completedOccurrences,
        1,
    );

    assert.equal(
        finished.failedOccurrences,
        1,
    );

    assertExecutionTiming(started, finished);
    assert.equal(db.expenses.size, 1);
});

test("46 競合発生時の終了ログ重複防止", async (t) => {
    const db = setup(t);

    db.state.beforeRuleRead = () => {
        db.updateRule(ruleId, {
            revision: 2,
        });
    };

    await assert.rejects(
        handler(event),
        /partially failed/,
    );

    const { started, finished } =
        assertExecutionLogs(
            db.logs,
            "PARTIAL_FAILURE",
        );

    assert.equal(
        finished.conflictOccurrences,
        1,
    );

    assert.equal(db.state.writes, 0);

    assertExecutionTiming(started, finished);
});

test("47 不正イベントの異常終了ログ", async (t) => {
    const db = setup(t);

    await assert.rejects(
        handler({}, {
            awsRequestId: "test-request-47",
        }),
        /Invalid auto generation scheduled time/,
    );

    const { started, finished } =
        assertExecutionLogs(
            db.logs,
            "FAILED",
        );

    assert.equal(
        finished.requestId,
        "test-request-47",
    );

    assert.equal(
        finished.stage,
        "EVENT_VALIDATION",
    );

    assert.equal(
        finished.errorCategory,
        "PERMANENT_FAILURE",
    );

    assert.equal(
        finished.errorCode,
        "INVALID_SCHEDULE_EVENT",
    );

    assert.equal(finished.targetDate, undefined);
    assert.equal(finished.scheduledTime, undefined);

    assert.equal(db.state.scans, 0);
    assert.equal(db.state.writes, 0);

    assertExecutionTiming(started, finished);
});

test("48 不正イベントに含まれる機密情報の保護", async (t) => {
    const db = setup(t);

    const secret = "PRIVATE_EVENT_INFORMATION";

    await assert.rejects(
        handler({
            scheduledTime: secret,
            token: secret,
            userId: secret,
        }),
        {
            message:
                "Invalid auto generation scheduled time.",
        },
    );

    assertExecutionLogs(
        db.logs,
        "FAILED",
    );

    assert.ok(
        !JSON.stringify(db.logs).includes(secret),
    );

    assert.equal(db.state.scans, 0);
    assert.equal(db.state.writes, 0);
});


// ==================================================
// 設定不備・AWS障害・機密情報保護
// ==================================================

test("49 環境変数不足時の異常終了ログ", async (t) => {
    const db = setup(t);

    delete process.env.AUTO_GENERATION_START_DATE;

    await assert.rejects(
        handler(event),
        /Required environment variable is missing/,
    );

    const { started, finished } =
        assertExecutionLogs(
            db.logs,
            "FAILED",
        );

    assert.equal(
        finished.stage,
        "CONFIGURATION",
    );

    assert.equal(
        finished.errorCategory,
        "PERMANENT_FAILURE",
    );

    assert.equal(
        finished.errorCode,
        "MISSING_ENVIRONMENT_VARIABLE",
    );

    assert.equal(
        finished.targetDate,
        "2026-01-20",
    );

    assert.equal(db.state.scans, 0);

    assertExecutionTiming(started, finished);
});

test("50 不正な自動生成有効化日の拒否", async (t) => {
    const db = setup(t);

    process.env.AUTO_GENERATION_START_DATE =
        "2026-02-30";

    await assert.rejects(
        handler(event),
        /Invalid auto generation start date/,
    );

    const { finished } =
        assertExecutionLogs(
            db.logs,
            "FAILED",
        );

    assert.equal(
        finished.stage,
        "CONFIGURATION",
    );

    assert.equal(
        finished.errorCategory,
        "PERMANENT_FAILURE",
    );

    assert.equal(
        finished.errorCode,
        "INVALID_AUTO_GENERATION_CONFIG",
    );

    assert.equal(db.state.scans, 0);
    assert.equal(db.state.writes, 0);
});

test("51 テーブル名重複の拒否", async (t) => {
    const db = setup(t);

    process.env.TRANSACTION_TABLE_NAME =
        tables.recurring;

    await assert.rejects(
        handler(event),
        /Invalid auto generation table configuration/,
    );

    const { finished } =
        assertExecutionLogs(
            db.logs,
            "FAILED",
        );

    assert.equal(
        finished.stage,
        "CONFIGURATION",
    );

    assert.equal(
        finished.errorCategory,
        "PERMANENT_FAILURE",
    );

    assert.equal(
        finished.errorCode,
        "INVALID_AUTO_GENERATION_CONFIG",
    );

    assert.equal(db.state.scans, 0);
    assert.equal(db.state.writes, 0);
});

test("52 DynamoDB通信障害の分類", async (t) => {
    const db = setup(t);

    db.state.failScan = true;

    db.state.scanError = Object.assign(
        new Error("Mock network timeout"),
        {
            name: "TimeoutError",
        },
    );

    await assert.rejects(
        handler(event),
        {
            message:
                "Recurring expense auto generation failed.",
        },
    );

    const { started, finished } =
        assertExecutionLogs(
            db.logs,
            "FAILED",
        );

    assert.equal(
        finished.stage,
        "AUTO_GENERATION",
    );

    assert.equal(
        finished.errorCategory,
        "RETRYABLE_FAILURE",
    );

    assert.equal(
        finished.errorCode,
        "NETWORK_FAILURE",
    );

    assert.equal(db.state.scans, 1);
    assert.equal(db.state.writes, 0);

    assertExecutionTiming(started, finished);
});

test("53 DynamoDB権限不足の分類", async (t) => {
    const db = setup(t);

    db.state.failScan = true;

    db.state.scanError = Object.assign(
        new Error("Mock access denied"),
        {
            name: "AccessDeniedException",
        },
    );

    await assert.rejects(
        handler(event),
        {
            message:
                "Recurring expense auto generation failed.",
        },
    );

    const { finished } =
        assertExecutionLogs(
            db.logs,
            "FAILED",
        );

    assert.equal(
        finished.stage,
        "AUTO_GENERATION",
    );

    assert.equal(
        finished.errorCategory,
        "PERMANENT_FAILURE",
    );

    assert.equal(
        finished.errorCode,
        "AWS_ACCESS_DENIED",
    );

    assert.equal(db.state.writes, 0);
});

test("54 AWS例外・ログの機密情報保護", async (t) => {
    const db = setup(t);

    const secret = "PRIVATE_AWS_ERROR_INFORMATION";

    db.state.failScan = true;

    db.state.scanError = Object.assign(
        new Error(secret),
        {
            name: "AccessDeniedException",
            userId: secret,
            groupId: secret,
            token: secret,
            resource: secret,
        },
    );

    await assert.rejects(
        handler(event),
        (error: unknown) => {
            assert.ok(error instanceof Error);

            assert.equal(
                error.message,
                "Recurring expense auto generation failed.",
            );

            assert.ok(
                !String(error.stack).includes(secret),
            );

            assert.equal(error.cause, undefined);

            return true;
        },
    );

    assertExecutionLogs(
        db.logs,
        "FAILED",
    );

    assert.ok(
        !JSON.stringify(db.logs).includes(secret),
    );

    assert.equal(db.state.writes, 0);
});

test("55 再実行時のリクエストIDの独立性", async (t) => {
    const db = setup(t);

    await handler(event, {
        awsRequestId: "test-request-first",
    });

    await handler(event, {
        awsRequestId: "test-request-retry",
    });

    const entries = executionLogs(db.logs);

    assert.equal(entries.length, 4);

    for (const requestId of [
        "test-request-first",
        "test-request-retry",
    ]) {
        const { started, finished } =
            assertExecutionLogs(
                entries.filter(
                    (log) =>
                        log.requestId === requestId,
                ),
                "COMPLETED",
            );

        assert.equal(
            finished.scheduledTime,
            "2026-01-19T15:10:00.000Z",
        );

        assertExecutionTiming(
            started,
            finished,
        );
    }

    assert.equal(db.expenses.size, 1);
    assert.equal(db.occurrences().length, 1);
    assert.equal(db.state.writes, 1);
});

test("56 正常終了ログの機密情報保護", async (t) => {
    const secretTitle = "PRIVATE_EXPENSE_TITLE";
    const secretStore = "PRIVATE_STORE_NAME";

    const db = setup(t, [
        makeRule(ruleId, {
            title: secretTitle,
            storeName: secretStore,
            amount: 987654321,
        }),
    ]);

    await handler(event);

    assertExecutionLogs(
        db.logs,
        "COMPLETED",
    );

    assert.equal(db.expenses.size, 1);

    const serialized = JSON.stringify(db.logs);

    for (const secret of [
        secretTitle,
        secretStore,
        "987654321",
        groupId,
        userId,
        ruleId,
        categoryId,
    ]) {
        assert.ok(
            !serialized.includes(secret),
        );
    }
});

// ⑥-7-3 登録直前の競合とグループ分離
const raceCases: { name: string; change: (db: ReturnType<typeof setup>) => void; unauthorized?: boolean }[] = [
    { name: "57 登録直前のメンバー無効化", change: db => { db.membership.status = "INACTIVE"; }, unauthorized: true },
    { name: "58 登録直前のMEMBERへの変更", change: db => { db.membership.role = "MEMBER"; }, unauthorized: true },
    { name: "59 登録直前のOWNERからADMINへの変更", change: db => { db.membership.role = "ADMIN"; } },
    { name: "60 登録直前のグループ無効化", change: db => { db.group.status = "INACTIVE"; }, unauthorized: true },
    { name: "61 登録直前のカテゴリ無効化", change: db => { db.category.status = "INACTIVE"; } },
    { name: "62 登録直前のカテゴリ所属変更", change: db => { db.category.groupId = "other-group"; } },
    { name: "63 登録直前の作成日時変更", change: db => db.updateRule(ruleId, { createdAt: "2025-11-30T00:00:00.000Z" }) },
    { name: "64 登録直前の更新日時変更", change: db => db.updateRule(ruleId, { updatedAt: "2025-12-02T00:00:00.000Z" }) },
    { name: "65 登録直前のルール停止", change: db => db.updateRule(ruleId, { active: false }) },
    { name: "66 登録直前のルール削除", change: db => { db.rows.delete(rowKey(groupId, `rule:${ruleId}`)); } },
];

for (const scenario of raceCases) {
    test(scenario.name, async t => {
        const db = setup(t);
        db.state.beforeWrite = () => {
            db.state.beforeWrite = undefined;
            scenario.change(db);
        };
        if (scenario.unauthorized) {
            const result = await handler(event);
            assert.equal(result.unauthorizedOccurrences, 1);
            assert.equal(result.completedOccurrences, 0);
        } else {
            await assert.rejects(handler(event), /partially failed/);
            const summary = db.logs.find(log => log.status === "PARTIAL_FAILURE");
            assert.ok(summary);
            assert.equal(summary.completedOccurrences, 0);
            assert.equal(Number(summary.failedOccurrences) + Number(summary.conflictOccurrences), 1);
        }
        assert.equal(db.state.writes, 1);
        assert.equal(db.expenses.size, 0);
        assert.equal(db.occurrences().length, 0);
    });
}

for (const sameId of [false, true]) {
    test(sameId ? "68 同一ルールIDのグループ分離" : "67 複数グループの独立生成", async t => {
        const otherGroup = "other-group";
        const otherUser = "other-owner";
        const otherCategory = "other-category";
        const otherRule = sameId ? ruleId : secondRuleId;
        const db = setup(t, [makeRule(ruleId), makeRule(otherRule, {
            groupId: otherGroup, createdByUserId: otherUser, categoryId: otherCategory,
        })]);
        db.memberships.set(rowKey(otherGroup, otherUser), {
            groupId: otherGroup, userId: otherUser, role: "ADMIN", status: "ACTIVE",
        });
        db.groups.set(otherGroup, { groupId: otherGroup, status: "ACTIVE" });
        db.categories.set(otherCategory, { id: otherCategory, groupId: otherGroup, status: "ACTIVE" });
        for (let i = 0; i < 2; i++) {
            const result = await handler(event);
            assert.equal(result.completedOccurrences, 2);
            assert.equal(db.expenses.size, 2);
            assert.equal(db.occurrences().length, 2);
        }
        for (const [g, u, c, r] of [[groupId, userId, categoryId, ruleId], [otherGroup, otherUser, otherCategory, otherRule]]) {
            const occurrence = db.rows.get(rowKey(g, `occurrence:${r}:2026-01`));
            assert.ok(occurrence);
            const expense = db.expenses.get(String(occurrence.expenseId));
            assert.ok(expense);
            assert.equal(expense.groupId, g);
            assert.equal(expense.userId, u);
            assert.equal(expense.createdByUserId, u);
            assert.equal(expense.categoryId, c);
        }
        assert.equal(db.state.writes, 2);
    });
}

// ⑥-7-4 障害・再実行・境界条件
function assertRecovery(db: ReturnType<typeof setup>, original: Item) {
    assert.equal(db.expenses.size, 2);
    assert.equal(db.occurrences().length, 2);
    assert.deepEqual(db.expenses.get(String(original.id)), original);
    assert.equal(new Set(db.occurrences().map(row => row.expenseId)).size, 2);
    for (const row of db.occurrences()) {
        assert.ok(db.expenses.has(String(row.expenseId)));
    }
}

test("69 フィルター適用後の空ページ", async t => {
    const db = setup(t, [makeRule(ruleId, { active: false }), makeRule(secondRuleId)]);
    db.state.pageSize = 1;
    const result = await handler(event);
    assert.equal(db.state.scans, 2);
    assert.equal(result.scannedRules, 1);
    assert.equal(result.completedOccurrences, 1);
    assert.equal(db.expenses.size, 1);
});

test("70 2ページ目のScan障害", async t => {
    const db = setup(t, [makeRule(ruleId), makeRule(secondRuleId)]);
    db.state.pageSize = 1;
    db.state.failScanAt = 2;
    db.state.scanError = Object.assign(new Error("Mock timeout"), { name: "TimeoutError" });
    await assert.rejects(handler(event), /auto generation failed/);
    assert.equal(db.state.scans, 2);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.occurrences().length, 1);
    assert.ok(db.logs.some(log => log.status === "FAILED" && log.errorCategory === "RETRYABLE_FAILURE"));
});

test("71 Scan障害復旧後の再実行", async t => {
    const db = setup(t, [makeRule(ruleId), makeRule(secondRuleId)]);
    db.state.pageSize = 1;
    db.state.failScanAt = 2;
    await assert.rejects(handler(event), /auto generation failed/);
    const original = [...db.expenses.values()][0];
    assert.ok(original);
    db.state.failScanAt = 0;
    const result = await handler(event);
    assert.equal(result.completedOccurrences, 2);
    assert.equal(db.state.writes, 2);
    assertRecovery(db, original);
});

test("72 複数ルールの一部失敗後の再実行", async t => {
    const db = setup(t, [makeRule(ruleId), makeRule(secondRuleId)]);
    db.state.rejectRuleId = secondRuleId;
    db.state.rejectWriteError = Object.assign(new Error("Mock timeout"), { name: "TimeoutError" });
    await assert.rejects(handler(event), /partially failed/);
    const original = [...db.expenses.values()][0];
    assert.ok(original);
    assert.equal(db.expenses.size, 1);
    assert.ok(db.logs.some(log => log.status === "PARTIAL_FAILURE" && log.retryableFailures === 1));
    db.state.rejectRuleId = "";
    const result = await handler(event);
    assert.equal(result.completedOccurrences, 2);
    assert.equal(result.failedOccurrences, 0);
    assert.equal(db.state.writes, 3);
    assertRecovery(db, original);
});

test("73 同一ルールの複数期間の一部失敗・再実行", async t => {
    const db = setup(t, [makeRule(ruleId, {
        startDate: "2026-01-04", frequency: "WEEKLY", adjustment: "NEXT",
        holidays: ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"],
    })]);
    const scheduled = { scheduledTime: "2026-01-12T15:10:00Z" };
    // 最初の書き込みだけを失敗させ、後続期間の処理継続を確認する。
    db.state.beforeWrite = () => {
        db.state.rejectRuleId = db.state.writes === 1 ? ruleId : "";
    };
    await assert.rejects(handler(scheduled), /partially failed/);
    assert.equal(db.expenses.size, 1);
    const original = [...db.expenses.values()][0];
    assert.ok(original);
    db.state.beforeWrite = undefined;
    db.state.rejectRuleId = "";
    const result = await handler(scheduled);
    assert.equal(result.completedOccurrences, 2);
    assert.equal(db.state.writes, 3);
    assertRecovery(db, original);
    assert.equal(new Set(db.occurrences().map(row => row.key)).size, 2);
});

test("74 日本時間23:59:59のイベント", async t => {
    const db = setup(t);
    const result = await handler({ scheduledTime: "2026-01-20T14:59:59Z" });
    assert.equal(result.targetDate, "2026-01-20");
    assert.equal(db.expenses.size, 1);
});

test("75 日本時間00:00:00のイベント", async t => {
    const db = setup(t, [makeRule(ruleId, { startDate: "2026-01-21" })]);
    const result = await handler({ scheduledTime: "2026-01-20T15:00:00Z" });
    assert.equal(result.targetDate, "2026-01-21");
    assert.equal(db.expenses.size, 1);
    assert.equal(db.occurrences()[0].scheduledDate, "2026-01-21");
});

test("76 祝日データ未対応年のルール評価", async t => {
    t.mock.method(Date, "now", () => Date.parse("2028-01-20T01:00:00Z"));
    const db = setup(t, [makeRule(ruleId, {
        startDate: "2028-01-20", adjustment: "NEXT",
    }), makeRule(secondRuleId, { startDate: "2028-01-20" })]);
    await assert.rejects(handler({ scheduledTime: "2028-01-19T15:10:00Z" }), /partially failed/);
    assert.equal(db.expenses.size, 1);
    assert.ok(db.rows.has(rowKey(groupId, `occurrence:${secondRuleId}:2028-01`)));
    assert.ok(db.logs.some(log => log.status === "PARTIAL_FAILURE" && log.failedRules === 1 && log.permanentFailures === 1 && log.completedOccurrences === 1));
});

// ==================================================
// ⑦-6 自動生成有効化フラグ・誤実行防止
// ==================================================

function assertNoDatabaseAccess(
    db: ReturnType<typeof setup>,
): void {
    assert.equal(db.state.scans, 0);
    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
    assert.equal(db.expenses.size, 0);
    assert.equal(db.occurrences().length, 0);
}

test("77 自動生成無効時は正常終了", async t => {
    const db = setup(t);

    process.env.AUTO_GENERATION_ENABLED = "false";

    const result = await lambdaHandler(event);

    assert.deepEqual(result, {
        status: "DISABLED",
    });

    assertNoDatabaseAccess(db);

    const { started, finished } =
        assertExecutionLogs(db.logs, "DISABLED");

    assertExecutionTiming(started, finished);
});

test("78 無効時は不正イベントも検証しない", async t => {
    const db = setup(t);

    process.env.AUTO_GENERATION_ENABLED = "false";

    const result = await lambdaHandler(undefined);

    assert.deepEqual(result, {
        status: "DISABLED",
    });

    assertNoDatabaseAccess(db);
    assertExecutionLogs(db.logs, "DISABLED");
});

test("79 無効時は他の環境変数を要求しない", async t => {
    const db = setup(t);

    process.env.AUTO_GENERATION_ENABLED = "false";

    delete process.env.AUTO_GENERATION_START_DATE;
    delete process.env.HOUSEHOLD_GROUP_TABLE_NAME;
    delete process.env.GROUP_MEMBER_TABLE_NAME;
    delete process.env.RECURRING_EXPENSE_TABLE_NAME;
    delete process.env.TRANSACTION_TABLE_NAME;
    delete process.env.CATEGORY_TABLE_NAME;

    const result = await lambdaHandler(event);

    assert.deepEqual(result, {
        status: "DISABLED",
    });

    assertNoDatabaseAccess(db);
    assertExecutionLogs(db.logs, "DISABLED");
});

const invalidEnablementCases: {
    name: string;
    value: string | undefined;
}[] = [
        { name: "80 有効化フラグ未設定", value: undefined },
        { name: "81 空文字を拒否", value: "" },
        { name: "82 大文字TRUEを拒否", value: "TRUE" },
        { name: "83 大文字FALSEを拒否", value: "FALSE" },
        { name: "84 数値文字列1を拒否", value: "1" },
        { name: "85 数値文字列0を拒否", value: "0" },
        { name: "86 前方空白を拒否", value: " true" },
        { name: "87 後方空白を拒否", value: "true " },
        {
            name: "88 その他の不正値を拒否",
            value: "PRIVATE_INVALID_ENABLEMENT_VALUE",
        },
    ];

for (const scenario of invalidEnablementCases) {
    test(scenario.name, async t => {
        const db = setup(t);

        if (scenario.value === undefined) {
            delete process.env.AUTO_GENERATION_ENABLED;
        } else {
            process.env.AUTO_GENERATION_ENABLED =
                scenario.value;
        }

        await assert.rejects(
            lambdaHandler(event),
            {
                message:
                    "Invalid auto generation enabled configuration.",
            },
        );

        assertNoDatabaseAccess(db);

        const { started, finished } =
            assertExecutionLogs(db.logs, "FAILED");

        assert.equal(
            finished.stage,
            "ENABLEMENT_CHECK",
        );

        assert.equal(
            finished.errorCategory,
            "PERMANENT_FAILURE",
        );

        assert.equal(
            finished.errorCode,
            "INVALID_AUTO_GENERATION_ENABLED",
        );

        assert.equal(finished.targetDate, undefined);
        assert.equal(finished.scheduledTime, undefined);

        assertExecutionTiming(started, finished);
    });
}

test("89 不正な有効化フラグをログに出力しない", async t => {
    const db = setup(t);

    const secret = "PRIVATE_ENABLEMENT_INFORMATION";

    process.env.AUTO_GENERATION_ENABLED = secret;

    await assert.rejects(
        lambdaHandler(event),
        (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.ok(!error.message.includes(secret));
            assert.ok(!String(error.stack).includes(secret));
            return true;
        },
    );

    assert.ok(
        !JSON.stringify(db.logs).includes(secret),
    );

    assertNoDatabaseAccess(db);
});

test("90 明示的なtrueでのみ自動生成を許可", async t => {
    const db = setup(t);

    process.env.AUTO_GENERATION_ENABLED = "true";

    const result = await handler(event);

    assert.equal(result.completedOccurrences, 1);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.occurrences().length, 1);
    assert.equal(db.state.writes, 1);

    assertExecutionLogs(db.logs, "COMPLETED");
});

test("91 trueでも有効化日前はDBアクセス禁止", async t => {
    const db = setup(t);

    process.env.AUTO_GENERATION_ENABLED = "true";
    process.env.AUTO_GENERATION_START_DATE =
        "9999-12-31";

    const result = await handler(event);

    assert.equal(result.completedOccurrences, 0);

    assertNoDatabaseAccess(db);
    assertExecutionLogs(db.logs, "COMPLETED");
});

test("92 無効化後の再実行では追加登録しない", async t => {
    const db = setup(t);

    await handler(event);

    const before = {
        scans: db.state.scans,
        reads: db.state.reads,
        writes: db.state.writes,
    };

    const originalExpenses =
        [...db.expenses.values()].map(item => ({ ...item }));

    const originalOccurrences =
        db.occurrences().map(item => ({ ...item }));

    process.env.AUTO_GENERATION_ENABLED = "false";

    const result = await lambdaHandler(event);

    assert.deepEqual(result, {
        status: "DISABLED",
    });

    assert.equal(db.state.scans, before.scans);
    assert.equal(db.state.reads, before.reads);
    assert.equal(db.state.writes, before.writes);

    assert.deepEqual(
        [...db.expenses.values()],
        originalExpenses,
    );

    assert.deepEqual(
        db.occurrences(),
        originalOccurrences,
    );
});
