import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";

import { ScanCommand } from "@aws-sdk/lib-dynamodb";

import type {
    ScanCommandOutput,
    ScanCommandInput,
} from "@aws-sdk/lib-dynamodb";

import {
    dynamo,
} from "../amplify/functions/householdGroupApi/dynamo";

import {
    readActiveRecurringExpenseRules,
    type AutoGenerationRule,
} from "../amplify/functions/recurringExpenseAutoGeneration/ruleReader";

const tableName = "mock-recurring-expense";

const ruleId =
    "11111111-1111-4111-8111-111111111111";

const baseRule = {
    groupId: "test-group",
    key: `rule:${ruleId}`,
    ruleId,
    active: true,
    revision: 1,
    createdByUserId: "test-owner",
    title: "テスト定期支出",
    amount: 5000,
    storeName: "テスト店舗",
    paymentMethod: "現金",
    startDate: "2026-01-01",
    frequency: "MONTHLY",
    adjustment: "FIXED",
    holidays: [],
};

type MockPage = Partial<ScanCommandOutput>;

function setup(
    t: TestContext,
    pages: MockPage[],
) {
    const requests: ScanCommandInput[] = [];

    const warnings: unknown[][] = [];

    t.mock.method(
        console,
        "warn",
        (...args: unknown[]) => {
            warnings.push(args);
        },
    );

    t.mock.method(
        dynamo,
        "send",
        async (command: unknown) => {
            if (!(command instanceof ScanCommand)) {
                throw new Error(
                    "Unexpected AWS command blocked",
                );
            }

            requests.push(command.input);

            const page =
                pages[requests.length - 1];

            if (!page) {
                throw new Error(
                    "Unexpected Scan request",
                );
            }

            return page;
        },
    );

    return {
        requests,
        warnings,
    };
}

async function collect(
    name = tableName,
): Promise<AutoGenerationRule[]> {
    const result: AutoGenerationRule[] = [];

    for await (
        const rule of
        readActiveRecurringExpenseRules(name)
    ) {
        result.push(rule);
    }

    return result;
}

// ==================================================
// 1. 基本取得処理
// ==================================================

test("01 有効な定期支出ルールを取得する", async (t) => {
    setup(t, [{
        Items: [baseRule],
    }]);

    const result = await collect();

    assert.equal(result.length, 1);
    assert.equal(result[0].ruleId, ruleId);
    assert.equal(
        result[0].createdByUserId,
        "test-owner",
    );
});

test("02 Scanの取得条件を確認する", async (t) => {
    const { requests } = setup(t, [{
        Items: [],
    }]);

    await collect();

    assert.equal(requests.length, 1);

    const request = requests[0];

    assert.equal(request.TableName, tableName);

    assert.equal(
        request.FilterExpression,
        "begins_with(#key, :prefix) AND #active = :enabled",
    );

    assert.deepEqual(
        request.ExpressionAttributeNames,
        {
            "#key": "key",
            "#active": "active",
        },
    );

    assert.deepEqual(
        request.ExpressionAttributeValues,
        {
            ":prefix": "rule:",
            ":enabled": true,
        },
    );

    assert.equal(request.ConsistentRead, true);
    assert.equal(request.Limit, 100);
});

test("03 対象が0件の場合は空配列を返す", async (t) => {
    setup(t, [{
        Items: [],
    }]);

    assert.deepEqual(await collect(), []);
});

test("04 Itemsが存在しない場合も処理できる", async (t) => {
    setup(t, [{}]);

    assert.deepEqual(await collect(), []);
});

// ==================================================
// 2. ページ分割
// ==================================================

test("05 複数ページのルールを取得する", async (t) => {
    const cursor = {
        groupId: baseRule.groupId,
        key: baseRule.key,
    };

    const secondId =
        "22222222-2222-4222-8222-222222222222";

    const { requests } = setup(t, [
        {
            Items: [baseRule],
            LastEvaluatedKey: cursor,
        },
        {
            Items: [{
                ...baseRule,
                groupId: "second-group",
                ruleId: secondId,
                key: `rule:${secondId}`,
            }],
        },
    ]);

    const result = await collect();

    assert.equal(result.length, 2);
    assert.equal(requests.length, 2);

    assert.deepEqual(
        requests[1].ExclusiveStartKey,
        cursor,
    );
});

test("06 空ページでも続きがあれば取得する", async (t) => {
    const { requests } = setup(t, [
        {
            Items: [],
            LastEvaluatedKey: {
                groupId: "test-group",
                key: "occurrence:test:2026-01",
            },
        },
        {
            Items: [baseRule],
        },
    ]);

    assert.equal((await collect()).length, 1);
    assert.equal(requests.length, 2);
});

test("07 空のLastEvaluatedKeyで取得を終了する", async (t) => {
    const { requests } = setup(t, [{
        Items: [baseRule],
        LastEvaluatedKey: {},
    }]);

    assert.equal((await collect()).length, 1);
    assert.equal(requests.length, 1);
});

test("08 必要なページだけを順次取得する", async (t) => {
    const { requests } = setup(t, [{
        Items: [baseRule],
        LastEvaluatedKey: {
            groupId: baseRule.groupId,
            key: baseRule.key,
        },
    }]);

    const iterator =
        readActiveRecurringExpenseRules(tableName);

    const first = await iterator.next();

    assert.equal(first.done, false);
    assert.equal(requests.length, 1);

    await iterator.return(undefined);

    assert.equal(requests.length, 1);
});

// ==================================================
// 3. 不正・無効なルールの除外
// ==================================================

test("09 停止済みルールを除外する", async (t) => {
    setup(t, [{
        Items: [{
            ...baseRule,
            active: false,
        }],
    }]);

    assert.deepEqual(await collect(), []);
});

test("10 発生履歴を除外する", async (t) => {
    setup(t, [{
        Items: [{
            ...baseRule,
            key: `occurrence:${ruleId}:2026-01`,
        }],
    }]);

    assert.deepEqual(await collect(), []);
});

test("11 作成者が不明なルールを除外する", async (t) => {
    const { warnings } = setup(t, [{
        Items: [{
            ...baseRule,
            createdByUserId: undefined,
        }],
    }]);

    assert.deepEqual(await collect(), []);
    assert.equal(warnings.length, 1);
});

test("12 空の作成者IDを拒否する", async (t) => {
    setup(t, [{
        Items: [
            {
                ...baseRule,
                createdByUserId: "",
            },
            {
                ...baseRule,
                createdByUserId: "   ",
            },
        ],
    }]);

    assert.deepEqual(await collect(), []);
});

test("13 不正なグループIDを拒否する", async (t) => {
    setup(t, [{
        Items: [
            {
                ...baseRule,
                groupId: "",
            },
            {
                ...baseRule,
                groupId: "   ",
            },
            {
                ...baseRule,
                groupId: undefined,
            },
        ],
    }]);

    assert.deepEqual(await collect(), []);
});

test("14 不正なルールIDを拒否する", async (t) => {
    setup(t, [{
        Items: [{
            ...baseRule,
            ruleId: "invalid-id",
            key: "rule:invalid-id",
        }],
    }]);

    assert.deepEqual(await collect(), []);
});

test("15 keyとruleIdの不一致を拒否する", async (t) => {
    setup(t, [{
        Items: [{
            ...baseRule,
            key: "rule:another-rule",
        }],
    }]);

    assert.deepEqual(await collect(), []);
});

test("16 不正なrevisionを拒否する", async (t) => {
    setup(t, [{
        Items: [
            {
                ...baseRule,
                revision: 0,
            },
            {
                ...baseRule,
                revision: -1,
            },
            {
                ...baseRule,
                revision: 1.5,
            },
            {
                ...baseRule,
                revision: "1",
            },
        ],
    }]);

    assert.deepEqual(await collect(), []);
});

test("17 不正なルールがあっても正常なルールを取得する", async (t) => {
    const { warnings } = setup(t, [{
        Items: [
            {
                ...baseRule,
                createdByUserId: "",
            },
            baseRule,
        ],
    }]);

    const result = await collect();

    assert.equal(result.length, 1);
    assert.equal(warnings.length, 1);
});

test("18 警告ログにルールの個人情報を含めない", async (t) => {
    const { warnings } = setup(t, [{
        Items: [{
            ...baseRule,
            createdByUserId: "",
        }],
    }]);

    await collect();

    const log = JSON.stringify(warnings);

    assert.ok(
        log.includes(
            "INVALID_RULE_OR_MISSING_CREATOR",
        ),
    );

    assert.ok(!log.includes(baseRule.title));
    assert.ok(!log.includes(baseRule.storeName));
    assert.ok(!log.includes(baseRule.groupId));
    assert.ok(!log.includes(ruleId));
});

// ==================================================
// 4. 異常系
// ==================================================

test("19 テーブル名が不正な場合は取得しない", async (t) => {
    const { requests } = setup(t, []);

    await assert.rejects(
        () => collect(""),
        /table name is required/,
    );

    await assert.rejects(
        () => collect("   "),
        /table name is required/,
    );

    assert.equal(requests.length, 0);
});

test("20 Scanの失敗を呼び出し元へ通知する", async (t) => {
    t.mock.method(
        dynamo,
        "send",
        async (command: unknown) => {
            assert.ok(
                command instanceof ScanCommand,
            );

            throw new Error(
                "Mock Scan failure",
            );
        },
    );

    await assert.rejects(
        () => collect(),
        /Mock Scan failure/,
    );
});
