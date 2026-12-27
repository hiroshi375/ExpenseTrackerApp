
import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";

import {
    GetCommand,
    TransactWriteCommand,
    type TransactWriteCommandInput,
} from "@aws-sdk/lib-dynamodb";

import { dynamo } from
    "../amplify/functions/householdGroupApi/dynamo";

import {
    generateRecurringExpense,
    AutoGenerationConflictError,
    type AutoGenerationGuard,
} from "../amplify/functions/householdGroupApi/recurringExpenseGeneration";

// ==================================================
// 1. テスト用データ
// ==================================================

type Input = Parameters<typeof generateRecurringExpense>[0];

type TransactItems =
    NonNullable<TransactWriteCommandInput["TransactItems"]>;

const groupId = "test-group";
const ruleId = "11111111-1111-4111-8111-111111111111";
const ruleKey = `rule:${ruleId}`;
const occurrenceKey = `occurrence:${ruleId}:2026-01`;

const tables = {
    group: "mock-group",
    membership: "mock-membership",
    recurring: "mock-recurring",
    transaction: "mock-transaction",
    category: "mock-category",
};

const owner = {
    groupId,
    userId: "test-owner",
    role: "OWNER",
};

const admin = {
    groupId,
    userId: "test-admin",
    role: "ADMIN",
};

const baseRule = {
    groupId,
    key: ruleKey,
    ruleId,
    revision: 1,
    active: true,
    title: "テスト定期支出",
    amount: 5000,
    storeName: "テスト店舗",
    paymentMethod: "現金",
    categoryId: "test-category",
    startDate: "2026-01-20",
    frequency: "MONTHLY",
    adjustment: "FIXED",
    holidays: [],
    createdByUserId: owner.userId,
    createdAt: "2025-12-01T00:00:00.000Z",
    updatedAt: "2025-12-01T00:00:00.000Z",
};

const baseAutoGeneration: AutoGenerationGuard = {
    expectedRevision: 1,
    expectedCreatorUserId: owner.userId,
    targetDate: "2026-01-20",
    scheduledTime: "2026-01-19T15:10:00.000Z",
    expectedPeriod: "2026-01",
    autoGenerationStartDate: "2026-01-01",
};

function autoGuard(
    overrides: Partial<AutoGenerationGuard> = {},
): AutoGenerationGuard {
    return {
        ...baseAutoGeneration,
        ...overrides,
    };
}

// ==================================================
// 2. DynamoDBの模擬処理
// ==================================================

function setup(t: TestContext) {
    const rows = new Map<string, Record<string, unknown>>();

    rows.set(ruleKey, { ...baseRule });

    const transactions: TransactItems[] = [];
    const expenses = new Map<string, Record<string, unknown>>();

    const state = {
        reads: 0,
        writes: 0,
        reauthorizations: 0,
        membershipActive: true,
        groupActive: true,
        categoryActive: true,
        loseResponse: false,
        rejectWrite: false,
        beforeWrite: undefined as (() => void) | undefined,
    };

    // 実際のDynamoDB通信を行わず、
    // テスト中はすべてのsend呼び出しを置き換える。
    t.mock.method(
        dynamo,
        "send",
        async (command: unknown) => {
            if (command instanceof GetCommand) {
                state.reads++;

                assert.equal(
                    command.input.TableName,
                    tables.recurring,
                );

                assert.equal(
                    command.input.ConsistentRead,
                    true,
                );

                assert.equal(
                    command.input.Key?.groupId,
                    groupId,
                );

                const key = String(command.input.Key?.key);
                const item = rows.get(key);

                return {
                    Item: item ? { ...item } : undefined,
                };
            }

            if (command instanceof TransactWriteCommand) {
                state.writes++;

                const items =
                    command.input.TransactItems ?? [];

                transactions.push(items);

                state.beforeWrite?.();

                if (
                    state.rejectWrite ||
                    !state.membershipActive ||
                    !state.groupActive ||
                    !state.categoryActive
                ) {
                    throw new Error(
                        "Mock transaction rejected",
                    );
                }

                const currentRule = rows.get(ruleKey);

                const ruleCondition = items.find(
                    (item) =>
                        item.ConditionCheck?.TableName ===
                        tables.recurring,
                )?.ConditionCheck;

                assert.ok(ruleCondition);

                if (
                    !currentRule?.active ||
                    currentRule.revision !==
                        ruleCondition
                            .ExpressionAttributeValues
                            ?.[":revision"]
                ) {
                    throw new Error(
                        "Mock rule revision conflict",
                    );
                }

                // 自動生成時の作成者確認を模擬する。
                if (
                    ruleCondition.ConditionExpression?.includes(
                        "createdByUserId = :creator",
                    ) &&
                    currentRule.createdByUserId !==
                    ruleCondition.ExpressionAttributeValues?.[
                    ":creator"
                    ]
                ) {
                    throw new Error(
                        "Mock rule creator conflict",
                    );
                }


                // 自動生成時の日時変更確認を模擬する。
                if (
                    ruleCondition.ConditionExpression?.includes(
                        "createdAt = :createdAt",
                    ) &&
                    currentRule.createdAt !==
                    ruleCondition.ExpressionAttributeValues?.[
                    ":createdAt"
                    ]
                ) {
                    throw new Error(
                        "Mock rule createdAt conflict",
                    );
                }

                if (
                    ruleCondition.ConditionExpression?.includes(
                        "updatedAt = :updatedAt",
                    ) &&
                    currentRule.updatedAt !==
                    ruleCondition.ExpressionAttributeValues?.[
                    ":updatedAt"
                    ]
                ) {
                    throw new Error(
                        "Mock rule updatedAt conflict",
                    );
                }

                const occurrence = items.find(
                    (item) =>
                        item.Put?.TableName ===
                        tables.recurring,
                )?.Put?.Item;

                const expense = items.find(
                    (item) =>
                        item.Put?.TableName ===
                        tables.transaction,
                )?.Put?.Item;

                assert.ok(occurrence);
                assert.ok(expense);

                const key = String(occurrence.key);
                const id = String(expense.id);

                if (rows.has(key) || expenses.has(id)) {
                    throw new Error(
                        "Mock duplicate occurrence",
                    );
                }

                // 一括登録を模擬する。
                rows.set(key, { ...occurrence });
                expenses.set(id, { ...expense });

                // 保存成功後の応答消失を模擬する。
                if (state.loseResponse) {
                    throw new Error(
                        "Mock response lost",
                    );
                }

                return {};
            }

            // 想定外のAWS操作も実行させない。
            throw new Error(
                "Unexpected AWS command blocked",
            );
        },
    );

    function input(
        overrides: Partial<Input> = {},
    ): Input {
        const membership =
            overrides.membership ?? owner;

        return {
            tables,
            groupId,
            ruleId,
            periodDate: "2026-01-20",
            membership,

            reauthorize: async () => {
                state.reauthorizations++;

                if (
                    !state.membershipActive ||
                    !state.groupActive
                ) {
                    throw new Error("Unauthorized.");
                }

                return membership;
            },

            ...overrides,
        };
    }

    return {
        rows,
        expenses,
        transactions,
        state,
        input,
    };
}

// ==================================================
// 3. 正常系
// ==================================================

test("01 OWNERによる手動生成", async (t) => {
    const db = setup(t);

    const id = await generateRecurringExpense(
        db.input(),
    );

    assert.ok(id);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.state.writes, 1);
});

test("02 ADMINによる手動生成", async (t) => {
    const db = setup(t);

    const id = await generateRecurringExpense(
        db.input({ membership: admin }),
    );

    assert.equal(
        db.expenses.get(id)?.userId,
        admin.userId,
    );
});

test("03 指定された登録者で支出明細を作成", async (t) => {
    const db = setup(t);

    const id = await generateRecurringExpense(
        db.input({ membership: admin }),
    );

    const expense = db.expenses.get(id);

    // ルール登録者はOWNERだが、
    // 手動生成時は操作したADMINを使用する。
    assert.equal(expense?.userId, admin.userId);
    assert.equal(
        expense?.createdByUserId,
        admin.userId,
    );

    assert.equal(expense?.amount, 5000);
    assert.equal(expense?.type, "expense");
    assert.equal(expense?.__typename, "Transaction");
    assert.equal(expense?.groupId, groupId);
    assert.equal(expense?.categoryId, "test-category");
});

test("04 発生履歴と支出明細の一括登録", async (t) => {
    const db = setup(t);

    const id = await generateRecurringExpense(
        db.input(),
    );

    assert.equal(db.transactions.length, 1);

    const items = db.transactions[0];
    const puts = items.filter((item) => item.Put);

    assert.equal(puts.length, 2);

    assert.equal(
        db.rows.get(occurrenceKey)?.expenseId,
        id,
    );

    assert.equal(
        db.rows.get(occurrenceKey)?.period,
        "2026-01",
    );

    assert.equal(
        db.rows.get(occurrenceKey)?.ruleId,
        ruleId,
    );

    assert.equal(
        puts.find(
            (item) =>
                item.Put?.TableName === tables.recurring,
        )?.Put?.ConditionExpression,
        "attribute_not_exists(groupId)",
    );

    assert.equal(
        puts.find(
            (item) =>
                item.Put?.TableName === tables.transaction,
        )?.Put?.ConditionExpression,
        "attribute_not_exists(id)",
    );
});

test("05 発生日の日本時間・UTC変換", async (t) => {
    const db = setup(t);

    const id = await generateRecurringExpense(
        db.input(),
    );

    assert.equal(
        db.expenses.get(id)?.transactionDate,
        "2026-01-19T15:00:00.000Z",
    );

    assert.equal(
        db.rows.get(occurrenceKey)?.scheduledDate,
        "2026-01-20",
    );
});

// ==================================================
// 4. 重複登録防止
// ==================================================

test("06 発生済み支出の再生成防止", async (t) => {
    const db = setup(t);

    const first = await generateRecurringExpense(
        db.input(),
    );

    const second = await generateRecurringExpense(
        db.input(),
    );

    assert.equal(first, second);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.state.writes, 1);
});

test("07 同一期間の並行実行", async (t) => {
    const db = setup(t);

    const ids = await Promise.all(
        Array.from(
            { length: 10 },
            () => generateRecurringExpense(db.input()),
        ),
    );

    assert.equal(new Set(ids).size, 1);
    assert.equal(db.expenses.size, 1);
    assert.ok(db.state.writes > 1);
    assert.ok(db.state.reauthorizations > 0);
});

test("08 登録成功後の応答消失・再送", async (t) => {
    const db = setup(t);

    db.state.loseResponse = true;

    const first = await generateRecurringExpense(
        db.input(),
    );

    const second = await generateRecurringExpense(
        db.input(),
    );

    assert.equal(first, second);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.state.writes, 1);
    assert.equal(db.state.reauthorizations, 1);
});

test("09 異なる期間の独立した生成", async (t) => {
    const db = setup(t);

    const january = await generateRecurringExpense(
        db.input(),
    );

    const february = await generateRecurringExpense(
        db.input({ periodDate: "2026-02-20" }),
    );

    assert.notEqual(january, february);
    assert.equal(db.expenses.size, 2);
    assert.equal(db.state.writes, 2);
});

// ==================================================
// 5. 認可・安全性
// ==================================================

test("10 MEMBERによる生成拒否", async (t) => {
    const db = setup(t);

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                membership: {
                    ...owner,
                    role: "MEMBER",
                },
            }),
        ),
        /Unauthorized/,
    );

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("11 APPROVERによる生成拒否", async (t) => {
    const db = setup(t);

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                membership: {
                    ...owner,
                    role: "APPROVER",
                },
            }),
        ),
        /Unauthorized/,
    );

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("12 異なるグループの生成拒否", async (t) => {
    const db = setup(t);

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                membership: {
                    ...owner,
                    groupId: "other-group",
                },
            }),
        ),
        /Unauthorized/,
    );

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("13 空のユーザーIDの拒否", async (t) => {
    const db = setup(t);

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                membership: {
                    ...owner,
                    userId: "",
                },
            }),
        ),
        /Unauthorized/,
    );

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("14 認可失効後のエラー復旧拒否", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.state.membershipActive = false;
    };

    await assert.rejects(
        generateRecurringExpense(db.input()),
        /Unauthorized/,
    );

    assert.equal(db.expenses.size, 0);
    assert.equal(db.rows.has(occurrenceKey), false);
    assert.equal(db.state.reauthorizations, 1);
});

test("15 メンバー・グループの有効性確認", async (t) => {
    const db = setup(t);

    await generateRecurringExpense(db.input());

    const items = db.transactions[0];

    const memberCondition = items.find(
        (item) =>
            item.ConditionCheck?.TableName ===
            tables.membership,
    )?.ConditionCheck;

    const groupCondition = items.find(
        (item) =>
            item.ConditionCheck?.TableName ===
            tables.group,
    )?.ConditionCheck;

    assert.deepEqual(
        memberCondition?.Key,
        {
            groupId,
            userId: owner.userId,
        },
    );

    assert.equal(
        memberCondition?.ConditionExpression,
        "#status = :active AND #role = :role",
    );

    assert.deepEqual(
        memberCondition?.ExpressionAttributeValues,
        {
            ":active": "ACTIVE",
            ":role": "OWNER",
        },
    );

    assert.deepEqual(
        groupCondition?.Key,
        { groupId },
    );

    assert.equal(
        groupCondition?.ConditionExpression,
        "#status = :active",
    );

    assert.deepEqual(
        groupCondition?.ExpressionAttributeValues,
        { ":active": "ACTIVE" },
    );

    db.state.groupActive = false;

    await assert.rejects(
        generateRecurringExpense(
            db.input({ periodDate: "2026-02-20" }),
        ),
        /Unauthorized/,
    );

    assert.equal(db.expenses.size, 1);
});

test("16 カテゴリの有効性確認", async (t) => {
    const db = setup(t);

    db.state.categoryActive = false;

    await assert.rejects(
        generateRecurringExpense(db.input()),
        /Mock transaction rejected/,
    );

    const condition = db.transactions[0].find(
        (item) =>
            item.ConditionCheck?.TableName ===
            tables.category,
    )?.ConditionCheck;

    assert.deepEqual(
        condition?.Key,
        { id: "test-category" },
    );

    assert.equal(
        condition?.ConditionExpression,
        "groupId = :groupId AND #status = :active",
    );

    assert.deepEqual(
        condition?.ExpressionAttributeValues,
        {
            ":groupId": groupId,
            ":active": "ACTIVE",
        },
    );

    assert.equal(db.expenses.size, 0);
    assert.equal(db.rows.has(occurrenceKey), false);
});

// ==================================================
// 6. 異常系
// ==================================================

test("17 停止済みルールの生成拒否", async (t) => {
    const db = setup(t);

    db.rows.set(
        ruleKey,
        { ...baseRule, active: false },
    );

    await assert.rejects(
        generateRecurringExpense(db.input()),
        /停止中/,
    );

    assert.equal(db.state.writes, 0);
});

test("18 存在しないルールの生成拒否", async (t) => {
    const db = setup(t);

    db.rows.delete(ruleKey);

    await assert.rejects(
        generateRecurringExpense(db.input()),
        /見つかりません/,
    );

    assert.equal(db.state.writes, 0);
});

test("19 未来日・不正日付の生成拒否", async (t) => {
    const db = setup(t);

    const futureYear =
        new Date().getUTCFullYear() + 1;

    for (const periodDate of [
        `${futureYear}-01-20`,
        "2026-02-30",
        "2026-01-21",
        "2026/01/20",
    ]) {
        await assert.rejects(
            generateRecurringExpense(
                db.input({ periodDate }),
            ),
            /発生日を確認/,
        );
    }

    assert.equal(db.state.writes, 0);
});

test("20 設定変更・書き込み失敗時のエラー処理", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.rows.set(
            ruleKey,
            { ...baseRule, revision: 2 },
        );
    };

    await assert.rejects(
        generateRecurringExpense(db.input()),
        /Mock rule revision conflict/,
    );

    const condition = db.transactions[0].find(
        (item) =>
            item.ConditionCheck?.TableName ===
            tables.recurring,
    )?.ConditionCheck;

    assert.equal(
        condition?.ConditionExpression,
        "revision = :revision AND active = :enabled",
    );

    assert.deepEqual(
        condition?.ExpressionAttributeValues,
        {
            ":revision": 1,
            ":enabled": true,
        },
    );

    db.state.beforeWrite = undefined;
    db.state.rejectWrite = true;

    await assert.rejects(
        generateRecurringExpense(db.input()),
        /Mock transaction rejected/,
    );

    assert.equal(db.expenses.size, 0);
    assert.equal(db.rows.has(occurrenceKey), false);
    assert.equal(db.state.reauthorizations, 2);
});


// ==================================================
// 4. 自動生成専用の安全制御テスト
// ==================================================

test("21 正常な自動生成", async (t) => {
    const db = setup(t);

    const id = await generateRecurringExpense(
        db.input({
            autoGeneration: autoGuard(),
        }),
    );

    assert.equal(db.expenses.size, 1);
    assert.equal(db.state.writes, 1);

    const expense = db.expenses.get(id);

    assert.equal(
        expense?.createdByUserId,
        owner.userId,
    );

    assert.equal(
        expense?.userId,
        owner.userId,
    );

    assert.equal(
        db.rows.get(occurrenceKey)?.expenseId,
        id,
    );

    const condition = db.transactions[0].find(
        (item) =>
            item.ConditionCheck?.TableName ===
            tables.recurring,
    )?.ConditionCheck;


    assert.equal(
        condition?.ConditionExpression,
        "revision = :revision AND active = :enabled AND createdByUserId = :creator AND createdAt = :createdAt AND updatedAt = :updatedAt",
    );

    assert.deepEqual(
        condition?.ExpressionAttributeValues,
        {
            ":revision": 1,
            ":enabled": true,
            ":creator": owner.userId,
            ":createdAt": baseRule.createdAt,
            ":updatedAt": baseRule.updatedAt,
        },
    );

});

test("22 リビジョン不一致を拒否する", async (t) => {
    const db = setup(t);

    db.rows.set(ruleKey, {
        ...baseRule,
        revision: 2,
    });

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.writes, 0);
    assert.equal(db.expenses.size, 0);
});

test("23 作成者不一致を拒否する", async (t) => {
    const db = setup(t);

    db.rows.set(ruleKey, {
        ...baseRule,
        createdByUserId: admin.userId,
    });

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.writes, 0);
});

test("24 登録者と作成者の不一致を拒否する", async (t) => {
    const db = setup(t);

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                membership: admin,
                autoGeneration: autoGuard(),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("25 自動生成対象日の不一致を拒否する", async (t) => {
    const db = setup(t);

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard({
                    targetDate: "2026-01-21",
                    scheduledTime: "2026-01-20T15:10:00.000Z",
                }),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.reads, 1);
    assert.equal(db.state.writes, 0);
});

test("26 自動生成対象期間の不一致を拒否する", async (t) => {
    const db = setup(t);

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard({
                    expectedPeriod: "2026-02",
                }),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.writes, 0);
});

test("27 有効化日前の自動生成を拒否する", async (t) => {
    const db = setup(t);

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard({
                    autoGenerationStartDate:
                        "2026-01-21",
                }),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("28 不正な有効化日を拒否する", async (t) => {
    const db = setup(t);

    for (const date of [
        "",
        "2026-02-30",
        "2026/01/01",
    ]) {
        await assert.rejects(
            generateRecurringExpense(
                db.input({
                    autoGeneration: autoGuard({
                        autoGenerationStartDate: date,
                    }),
                }),
            ),
            AutoGenerationConflictError,
        );
    }

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("29 未来日の自動生成を拒否する", async (t) => {
    const db = setup(t);

    const futureYear =
        new Date().getUTCFullYear() + 1;

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard({
                    targetDate: `${futureYear}-01-20`,
                    scheduledTime: `${futureYear}-01-19T15:10:00.000Z`,
                }),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});

test("30 登録直前のリビジョン変更を拒否する", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.rows.set(ruleKey, {
            ...baseRule,
            revision: 2,
        });
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        /Mock rule revision conflict/,
    );

    assert.equal(db.state.writes, 1);
    assert.equal(db.expenses.size, 0);
    assert.equal(db.rows.has(occurrenceKey), false);
});

test("31 登録直前の作成者変更を拒否する", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.rows.set(ruleKey, {
            ...baseRule,
            createdByUserId: admin.userId,
        });
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        /Mock rule creator conflict/,
    );

    assert.equal(db.state.writes, 1);
    assert.equal(db.expenses.size, 0);
    assert.equal(db.rows.has(occurrenceKey), false);
});

test("32 手動生成と自動生成の並行実行", async (t) => {
    const db = setup(t);

    const [manualId, autoId] = await Promise.all([
        generateRecurringExpense(
            db.input(),
        ),
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
    ]);

    assert.equal(manualId, autoId);
    assert.equal(db.expenses.size, 1);

    assert.equal(
        db.rows.get(occurrenceKey)?.expenseId,
        manualId,
    );
});

test("33 発生済み明細でも条件不一致を拒否する", async (t) => {
    const db = setup(t);

    await generateRecurringExpense(
        db.input(),
    );

    db.rows.set(ruleKey, {
        ...baseRule,
        revision: 2,
    });

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.writes, 1);
    assert.equal(db.expenses.size, 1);
});

test("34 自動生成時の応答消失・再送", async (t) => {
    const db = setup(t);

    db.state.loseResponse = true;

    const firstId = await generateRecurringExpense(
        db.input({
            autoGeneration: autoGuard(),
        }),
    );

    db.state.loseResponse = false;

    const secondId = await generateRecurringExpense(
        db.input({
            autoGeneration: autoGuard(),
        }),
    );

    assert.equal(firstId, secondId);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.state.writes, 1);
    assert.equal(db.state.reauthorizations, 1);
});

test("35 自動生成時の認可失効を拒否する", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.state.membershipActive = false;
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        /Unauthorized/,
    );

    assert.equal(db.expenses.size, 0);
    assert.equal(db.rows.has(occurrenceKey), false);
    assert.equal(db.state.reauthorizations, 1);
});

test("36 不正なリビジョンを拒否する", async (t) => {
    const db = setup(t);

    for (const revision of [
        0,
        -1,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
    ]) {
        await assert.rejects(
            generateRecurringExpense(
                db.input({
                    autoGeneration: autoGuard({
                        expectedRevision: revision,
                    }),
                }),
            ),
            AutoGenerationConflictError,
        );
    }

    assert.equal(db.state.reads, 0);
    assert.equal(db.state.writes, 0);
});


// ==================================================
// 5. 自動生成の復旧時における競合制御
// ==================================================

test("37 復旧時のリビジョン変更を拒否する", async (t) => {
    const db = setup(t);

    const manualId = await generateRecurringExpense(
        db.input({ periodDate: "2026-02-20" }),
    );

    const februaryKey =
        `occurrence:${ruleId}:2026-02`;

    const existing = db.rows.get(februaryKey);

    assert.ok(existing);

    // 自動生成の書き込み直前に、
    // 別処理による発生履歴登録と設定変更を模擬する。
    db.state.beforeWrite = () => {
        db.rows.set(ruleKey, {
            ...baseRule,
            revision: 2,
        });

        db.rows.set(occurrenceKey, {
            ...existing,
            key: occurrenceKey,
            period: "2026-01",
            nominalDate: "2026-01-20",
            scheduledDate: "2026-01-20",
        });
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.writes, 2);
    assert.equal(db.state.reauthorizations, 1);
    assert.equal(db.expenses.size, 1);

    assert.equal(
        db.rows.get(occurrenceKey)?.expenseId,
        manualId,
    );
});

test("38 復旧時の作成者変更を拒否する", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.rows.set(ruleKey, {
            ...baseRule,
            createdByUserId: admin.userId,
        });

        db.rows.set(occurrenceKey, {
            groupId,
            key: occurrenceKey,
            ruleId,
            expenseId: "existing-expense",
            period: "2026-01",
            nominalDate: "2026-01-20",
            scheduledDate: "2026-01-20",
        });

        db.expenses.set("existing-expense", {
            id: "existing-expense",
            groupId,
            userId: owner.userId,
        });
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.writes, 1);
    assert.equal(db.state.reauthorizations, 1);
    assert.equal(db.expenses.size, 1);

    assert.equal(
        db.rows.get(occurrenceKey)?.expenseId,
        "existing-expense",
    );
});

test("39 復旧時のルール停止を拒否する", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.rows.set(ruleKey, {
            ...baseRule,
            active: false,
        });

        db.rows.set(occurrenceKey, {
            groupId,
            key: occurrenceKey,
            ruleId,
            expenseId: "existing-expense",
            period: "2026-01",
            nominalDate: "2026-01-20",
            scheduledDate: "2026-01-20",
        });

        db.expenses.set("existing-expense", {
            id: "existing-expense",
            groupId,
            userId: owner.userId,
        });
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.writes, 1);
    assert.equal(db.state.reauthorizations, 1);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.rows.has(occurrenceKey), true);
});

test("40 復旧時のルール削除を拒否する", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.rows.delete(ruleKey);

        db.rows.set(occurrenceKey, {
            groupId,
            key: occurrenceKey,
            ruleId,
            expenseId: "existing-expense",
            period: "2026-01",
            nominalDate: "2026-01-20",
            scheduledDate: "2026-01-20",
        });

        db.expenses.set("existing-expense", {
            id: "existing-expense",
            groupId,
            userId: owner.userId,
        });
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        AutoGenerationConflictError,
    );

    assert.equal(db.state.writes, 1);
    assert.equal(db.state.reauthorizations, 1);
    assert.equal(db.expenses.size, 1);
    assert.equal(db.rows.has(ruleKey), false);
    assert.equal(db.rows.has(occurrenceKey), true);
});


// ==================================================
// 6. 遅延再実行時の日時競合制御
// ==================================================

test("41 登録直前の作成日時変更を拒否", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.rows.set(ruleKey, {
            ...baseRule,
            createdAt: "2026-01-19T23:00:00.000Z",
        });
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        /Mock rule createdAt conflict/,
    );

    assert.equal(db.state.writes, 1);
    assert.equal(db.expenses.size, 0);
    assert.equal(db.rows.has(occurrenceKey), false);
});

test("42 登録直前の更新日時変更を拒否", async (t) => {
    const db = setup(t);

    db.state.beforeWrite = () => {
        db.rows.set(ruleKey, {
            ...baseRule,
            updatedAt: "2026-01-19T23:00:00.000Z",
        });
    };

    await assert.rejects(
        generateRecurringExpense(
            db.input({
                autoGeneration: autoGuard(),
            }),
        ),
        /Mock rule updatedAt conflict/,
    );

    assert.equal(db.state.writes, 1);
    assert.equal(db.expenses.size, 0);
    assert.equal(db.rows.has(occurrenceKey), false);
});

test("43 日時情報がないルールでも手動生成は可能", async (t) => {
    const db = setup(t);

    db.rows.set(ruleKey, {
        ...baseRule,
        createdAt: undefined,
        updatedAt: undefined,
    });

    const id = await generateRecurringExpense(
        db.input(),
    );

    assert.ok(id);
    assert.equal(db.state.writes, 1);
    assert.equal(db.expenses.size, 1);
    assert.equal(
        db.rows.get(occurrenceKey)?.expenseId,
        id,
    );
});
