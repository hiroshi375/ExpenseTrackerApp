import { test } from "node:test";
import { strict as assert } from "node:assert";

import {
    checkRuleSchedule,
    parseScheduledTimestamp,
} from "../amplify/functions/recurringExpenseAutoGeneration/scheduleGuard";

const scheduledTime = "2026-01-19T15:10:00.000Z";

const baseRule = {
    createdAt: "2025-12-01T00:00:00.000Z",
    updatedAt: "2026-01-19T15:00:00.000Z",
};

test("01 実行予定日時より前のルールを許可", () => {
    assert.equal(
        checkRuleSchedule(baseRule, scheduledTime),
        "ELIGIBLE",
    );
});

test("02 実行予定日時と同時刻のルールを許可", () => {
    assert.equal(
        checkRuleSchedule(
            {
                createdAt: scheduledTime,
                updatedAt: scheduledTime,
            },
            scheduledTime,
        ),
        "ELIGIBLE",
    );
});

test("03 実行予定日時より後の新規ルールを拒否", () => {
    assert.equal(
        checkRuleSchedule(
            {
                createdAt: "2026-01-19T15:10:00.001Z",
                updatedAt: "2026-01-19T15:10:00.001Z",
            },
            scheduledTime,
        ),
        "CREATED_AFTER_SCHEDULE",
    );
});

test("04 実行予定日時より後の設定変更を拒否", () => {
    assert.equal(
        checkRuleSchedule(
            {
                ...baseRule,
                updatedAt: "2026-01-19T23:00:00.000Z",
            },
            scheduledTime,
        ),
        "UPDATED_AFTER_SCHEDULE",
    );
});

test("05 作成日時が欠落したルールを拒否", () => {
    assert.equal(
        checkRuleSchedule(
            {
                updatedAt: baseRule.updatedAt,
            },
            scheduledTime,
        ),
        "INVALID_TIMESTAMPS",
    );
});

test("06 更新日時が欠落したルールを拒否", () => {
    assert.equal(
        checkRuleSchedule(
            {
                createdAt: baseRule.createdAt,
            },
            scheduledTime,
        ),
        "INVALID_TIMESTAMPS",
    );
});

test("07 不正な作成日時を拒否", () => {
    for (const createdAt of [
        "",
        "invalid",
        null,
        "2026-02-30T00:00:00.000Z",
    ]) {
        assert.equal(
            checkRuleSchedule(
                {
                    ...baseRule,
                    createdAt,
                },
                scheduledTime,
            ),
            "INVALID_TIMESTAMPS",
        );
    }
});

test("08 不正な更新日時を拒否", () => {
    for (const updatedAt of [
        "",
        "invalid",
        null,
        "2026-01-19T25:00:00.000Z",
    ]) {
        assert.equal(
            checkRuleSchedule(
                {
                    ...baseRule,
                    updatedAt,
                },
                scheduledTime,
            ),
            "INVALID_TIMESTAMPS",
        );
    }
});

test("09 作成日時と更新日時の矛盾を拒否", () => {
    assert.equal(
        checkRuleSchedule(
            {
                createdAt: "2026-01-10T00:00:00.000Z",
                updatedAt: "2026-01-09T00:00:00.000Z",
            },
            scheduledTime,
        ),
        "INVALID_TIMESTAMPS",
    );
});

test("10 ミリ秒なしのUTC日時を許可", () => {
    assert.equal(
        parseScheduledTimestamp(
            "2026-01-19T15:10:00Z",
        ),
        parseScheduledTimestamp(scheduledTime),
    );

    assert.equal(
        checkRuleSchedule(
            {
                createdAt: "2025-12-01T00:00:00Z",
                updatedAt: "2026-01-19T15:10:00Z",
            },
            scheduledTime,
        ),
        "ELIGIBLE",
    );
});

test("11 存在しない日付を拒否", () => {
    for (const value of [
        "2026-02-29T00:00:00Z",
        "2026-02-30T00:00:00Z",
        "2026-04-31T00:00:00Z",
        "2026-13-01T00:00:00Z",
        "2026-01-19T24:00:00Z",
    ]) {
        assert.equal(
            parseScheduledTimestamp(value),
            undefined,
        );
    }

    assert.equal(
        parseScheduledTimestamp(
            "2024-02-29T00:00:00Z",
        ),
        Date.parse("2024-02-29T00:00:00Z"),
    );
});

test("12 UTC以外の日時形式を拒否", () => {
    for (const value of [
        "2026-01-20T00:10:00+09:00",
        "2026-01-19T15:10:00+00:00",
        "2026-01-19T15:10:00",
        "2026/01/19 15:10:00",
        "2026-01-19",
    ]) {
        assert.equal(
            parseScheduledTimestamp(value),
            undefined,
        );
    }
});

test("13 不正な実行予定日時を拒否", () => {
    for (const value of [
        "",
        "invalid",
        "2026-02-30T00:00:00Z",
    ]) {
        assert.equal(
            checkRuleSchedule(baseRule, value),
            "INVALID_TIMESTAMPS",
        );
    }

    for (const value of [
        undefined,
        null,
        123456789,
        {},
    ]) {
        assert.equal(
            parseScheduledTimestamp(value),
            undefined,
        );
    }
});
