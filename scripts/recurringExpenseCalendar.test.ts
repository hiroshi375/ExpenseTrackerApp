
import { test } from "node:test";
import { strict as assert } from "node:assert";

import {
    isRecurringDate,
    recurringToday,
    resolveRecurringDate,
    nextRecurringDate,
} from "../amplify/functions/householdGroupApi/recurringExpenseCalendar";

import {
    isJapanPublicHoliday,
} from "../amplify/functions/householdGroupApi/japanPublicHolidays";

type Schedule = Parameters<typeof resolveRecurringDate>[0];

function rule(overrides: Partial<Schedule> = {}): Schedule {
    return {
        startDate: "2026-01-20",
        frequency: "MONTHLY",
        adjustment: "FIXED",
        holidays: [],
        ...overrides,
    };
}

// ==================================================
// 1. 日付・日本時間の判定
// ==================================================

test("正常な日付を受け付ける", () => {
    assert.equal(isRecurringDate("2026-12-25"), true);
});

test("閏年の2月29日を受け付ける", () => {
    assert.equal(isRecurringDate("2028-02-29"), true);
});

test("存在しない日付を拒否する", () => {
    assert.equal(isRecurringDate("2027-02-29"), false);
    assert.equal(isRecurringDate("2026-02-30"), false);
    assert.equal(isRecurringDate("2026-13-01"), false);
});

test("不正な日付形式を拒否する", () => {
    assert.equal(isRecurringDate("2026/12/25"), false);
    assert.equal(isRecurringDate("2026-1-1"), false);
    assert.equal(isRecurringDate(""), false);
});

test("日本時間の午前0時で日付が切り替わる", () => {
    assert.equal(
        recurringToday(Date.parse("2026-12-31T14:59:59Z")),
        "2026-12-31",
    );

    assert.equal(
        recurringToday(Date.parse("2026-12-31T15:00:00Z")),
        "2027-01-01",
    );
});

// ==================================================
// 2. 定期支出の発生日
// ==================================================

test("毎週固定日の発生日を計算する", () => {
    const schedule = rule({
        startDate: "2026-12-07",
        frequency: "WEEKLY",
    });

    assert.deepEqual(
        resolveRecurringDate(schedule, "2026-12-14"),
        {
            period: "2026-12-14",
            nominalDate: "2026-12-14",
            scheduledDate: "2026-12-14",
        },
    );
});

test("毎週指定と異なる曜日を拒否する", () => {
    const schedule = rule({
        startDate: "2026-12-07",
        frequency: "WEEKLY",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2026-12-15"),
        undefined,
    );
});

test("年をまたぐ週の期間キーを計算する", () => {
    const schedule = rule({
        startDate: "2026-12-25",
        frequency: "WEEKLY",
    });

    assert.deepEqual(
        resolveRecurringDate(schedule, "2027-01-01"),
        {
            period: "2026-12-28",
            nominalDate: "2027-01-01",
            scheduledDate: "2027-01-01",
        },
    );
});

test("毎月固定日の発生日を計算する", () => {
    assert.deepEqual(
        resolveRecurringDate(rule(), "2026-12-20"),
        {
            period: "2026-12",
            nominalDate: "2026-12-20",
            scheduledDate: "2026-12-20",
        },
    );
});

test("平年の2月は月末28日に調整する", () => {
    const schedule = rule({
        startDate: "2027-01-31",
    });

    assert.deepEqual(
        resolveRecurringDate(schedule, "2027-02-28"),
        {
            period: "2027-02",
            nominalDate: "2027-02-28",
            scheduledDate: "2027-02-28",
        },
    );
});

test("閏年の2月は月末29日に調整する", () => {
    const schedule = rule({
        startDate: "2028-01-31",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2028-02-29")
            ?.scheduledDate,
        "2028-02-29",
    );
});

test("毎年固定日の発生日を計算する", () => {
    const schedule = rule({
        startDate: "2026-06-15",
        frequency: "YEARLY",
    });

    assert.deepEqual(
        resolveRecurringDate(schedule, "2027-06-15"),
        {
            period: "2027",
            nominalDate: "2027-06-15",
            scheduledDate: "2027-06-15",
        },
    );
});

test("毎年の閏日を平年の2月28日に調整する", () => {
    const schedule = rule({
        startDate: "2024-02-29",
        frequency: "YEARLY",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2027-02-28")
            ?.scheduledDate,
        "2027-02-28",
    );
});

test("毎年指定と異なる月を拒否する", () => {
    const schedule = rule({
        startDate: "2026-06-15",
        frequency: "YEARLY",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2027-07-15"),
        undefined,
    );
});

// ==================================================
// 3. 土日・祝日・稼働日
// ==================================================

test("日曜日の発生日を金曜日に前倒しする", () => {
    const schedule = rule({
        adjustment: "PREVIOUS",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2026-12-20")
            ?.scheduledDate,
        "2026-12-18",
    );
});

test("日曜日の発生日を月曜日に後ろ倒しする", () => {
    const schedule = rule({
        adjustment: "NEXT",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2026-12-20")
            ?.scheduledDate,
        "2026-12-21",
    );
});

test("祝日の発生日を前稼働日に調整する", () => {
    const schedule = rule({
        startDate: "2026-01-03",
        adjustment: "PREVIOUS",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2026-11-03")
            ?.scheduledDate,
        "2026-11-02",
    );
});

test("祝日の発生日を翌稼働日に調整する", () => {
    const schedule = rule({
        startDate: "2026-01-03",
        adjustment: "NEXT",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2026-11-03")
            ?.scheduledDate,
        "2026-11-04",
    );
});

test("振替休日を休業日として扱う", () => {
    assert.equal(
        isJapanPublicHoliday("2027-03-22"),
        true,
    );

    const schedule = rule({
        startDate: "2027-01-22",
        adjustment: "NEXT",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2027-03-22")
            ?.scheduledDate,
        "2027-03-23",
    );
});

test("任意の休業日を考慮する", () => {
    const schedule = rule({
        adjustment: "NEXT",
        holidays: ["2026-12-21"],
    });

    assert.equal(
        resolveRecurringDate(schedule, "2026-12-20")
            ?.scheduledDate,
        "2026-12-22",
    );
});

test("第1稼働日を計算する", () => {
    const schedule = rule({
        startDate: "2026-01-01",
        adjustment: "NEXT",
        businessDay: 1,
    });

    assert.deepEqual(
        resolveRecurringDate(schedule, "2027-01-01"),
        {
            period: "2027-01",
            nominalDate: "2027-01-04",
            scheduledDate: "2027-01-04",
        },
    );
});

test("第3稼働日を計算する", () => {
    const schedule = rule({
        startDate: "2026-01-01",
        adjustment: "NEXT",
        businessDay: 3,
    });

    assert.equal(
        resolveRecurringDate(schedule, "2027-01-01")
            ?.scheduledDate,
        "2027-01-06",
    );
});

test("存在しない第23稼働日は生成対象外とする", () => {
    const schedule = rule({
        startDate: "2026-01-01",
        adjustment: "NEXT",
        businessDay: 23,
    });

    assert.equal(
        resolveRecurringDate(schedule, "2027-02-01"),
        undefined,
    );
});

test("月をまたぐ前倒しでも元の期間キーを維持する", () => {
    const schedule = rule({
        startDate: "2026-01-01",
        adjustment: "PREVIOUS",
    });

    assert.deepEqual(
        resolveRecurringDate(schedule, "2026-08-01"),
        {
            period: "2026-08",
            nominalDate: "2026-08-01",
            scheduledDate: "2026-07-31",
        },
    );
});

test("年をまたぐ後ろ倒しでも元の期間キーを維持する", () => {
    const schedule = rule({
        startDate: "2026-01-31",
        adjustment: "NEXT",
        holidays: ["2026-12-31"],
    });

    assert.deepEqual(
        resolveRecurringDate(schedule, "2026-12-31"),
        {
            period: "2026-12",
            nominalDate: "2026-12-31",
            scheduledDate: "2027-01-04",
        },
    );
});

// ==================================================
// 4. 期間・安全性
// ==================================================

test("開始日前の発生日を拒否する", () => {
    const schedule = rule({
        startDate: "2026-12-20",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2026-11-20"),
        undefined,
    );
});

test("終了日後の発生日を拒否する", () => {
    const schedule = rule({
        endDate: "2026-12-31",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2027-01-20"),
        undefined,
    );
});

test("終了日当日の発生日を受け付ける", () => {
    const schedule = rule({
        endDate: "2026-12-20",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2026-12-20")
            ?.scheduledDate,
        "2026-12-20",
    );
});

test("次回の固定発生日を計算する", () => {
    assert.equal(
        nextRecurringDate(rule(), "2026-12-25"),
        "2027-01-20",
    );
});

test("調整後の次回発生日を計算する", () => {
    const schedule = rule({
        adjustment: "NEXT",
    });

    assert.equal(
        nextRecurringDate(schedule, "2026-12-20"),
        "2026-12-21",
    );
});

test("終了済みの定期支出には次回発生日がない", () => {
    const schedule = rule({
        endDate: "2026-12-20",
    });

    assert.equal(
        nextRecurringDate(schedule, "2026-12-25"),
        undefined,
    );
});

test("祝日データ未対応年の稼働日調整を拒否する", () => {
    const schedule = rule({
        startDate: "2028-01-03",
        adjustment: "NEXT",
    });

    assert.throws(
        () => resolveRecurringDate(schedule, "2028-01-03"),
        /対象年の国民の祝日データが未更新/,
    );
});

test("固定日は祝日データ未対応年でも計算できる", () => {
    const schedule = rule({
        startDate: "2028-01-20",
        adjustment: "FIXED",
    });

    assert.equal(
        resolveRecurringDate(schedule, "2028-02-20")
            ?.scheduledDate,
        "2028-02-20",
    );
});
