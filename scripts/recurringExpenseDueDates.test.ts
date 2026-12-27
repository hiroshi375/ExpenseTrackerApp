import { test } from "node:test";
import { strict as assert } from "node:assert";

import {
    findRecurringExpenseDueDates,
} from "../amplify/functions/householdGroupApi/recurringExpenseDueDates";

type Input =
    Parameters<typeof findRecurringExpenseDueDates>[0];

type Rule = Input["rule"];

const baseRule: Rule = {
    active: true,
    startDate: "2026-01-01",
    frequency: "MONTHLY",
    adjustment: "FIXED",
    holidays: [],
};

function due(
    targetDate: string,
    overrides: Partial<Rule> = {},
    autoGenerationStartDate = "2026-01-01",
) {
    return findRecurringExpenseDueDates({
        rule: {
            ...baseRule,
            ...overrides,
        },
        targetDate,
        autoGenerationStartDate,
    });
}

// ==================================================
// 1. 基本的な日付計算
// ==================================================

test("01 毎月固定日の生成対象を抽出する", () => {
    assert.deepEqual(due("2026-02-01"), [{
        period: "2026-02",
        nominalDate: "2026-02-01",
        scheduledDate: "2026-02-01",
    }]);
});

test("02 発生日以外は生成対象外とする", () => {
    assert.deepEqual(due("2026-02-02"), []);
});

test("03 毎週指定日の生成対象を抽出する", () => {
    const result = due("2026-01-12", {
        startDate: "2026-01-05",
        frequency: "WEEKLY",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].period, "2026-01-12");
});

test("04 毎週指定曜日以外は対象外とする", () => {
    assert.deepEqual(due("2026-01-13", {
        startDate: "2026-01-05",
        frequency: "WEEKLY",
    }), []);
});

test("05 毎年指定日の生成対象を抽出する", () => {
    const result = due("2027-06-15", {
        startDate: "2026-06-15",
        frequency: "YEARLY",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].period, "2027");
});

test("06 平年2月の月末を抽出する", () => {
    const result = due("2026-02-28", {
        startDate: "2026-01-31",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].nominalDate, "2026-02-28");
});

test("07 閏年2月の月末を抽出する", () => {
    const result = due("2028-02-29", {
        startDate: "2026-01-31",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].nominalDate, "2028-02-29");
});

test("08 毎年の閏日を平年に調整する", () => {
    const result = due("2025-02-28", {
        startDate: "2024-02-29",
        frequency: "YEARLY",
    }, "2024-01-01");

    assert.equal(result.length, 1);
    assert.equal(result[0].period, "2025");
});

// ==================================================
// 2. 稼働日調整
// ==================================================

test("09 日曜日の支出を金曜日に前倒しする", () => {
    const result = due("2026-02-06", {
        startDate: "2026-01-08",
        adjustment: "PREVIOUS",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].nominalDate, "2026-02-08");
});

test("10 日曜日の支出を月曜日に後ろ倒しする", () => {
    const result = due("2026-02-09", {
        startDate: "2026-01-08",
        adjustment: "NEXT",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].nominalDate, "2026-02-08");
});

test("11 月をまたぐ前倒しを抽出する", () => {
    assert.deepEqual(due("2026-07-31", {
        adjustment: "PREVIOUS",
    }), [{
        period: "2026-08",
        nominalDate: "2026-08-01",
        scheduledDate: "2026-07-31",
    }]);
});

test("12 年をまたぐ後ろ倒しを抽出する", () => {
    assert.deepEqual(due("2027-01-04", {
        startDate: "2026-01-31",
        adjustment: "NEXT",
        holidays: ["2026-12-31"],
    }), [{
        period: "2026-12",
        nominalDate: "2026-12-31",
        scheduledDate: "2027-01-04",
    }]);
});

test("13 祝日を考慮して前倒しする", () => {
    const result = due("2026-02-10", {
        startDate: "2026-01-11",
        adjustment: "PREVIOUS",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].nominalDate, "2026-02-11");
});

test("14 祝日を考慮して後ろ倒しする", () => {
    const result = due("2026-02-12", {
        startDate: "2026-01-11",
        adjustment: "NEXT",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].nominalDate, "2026-02-11");
});

test("15 休業日は調整済み発生日にならない", () => {
    assert.deepEqual(due("2026-02-08", {
        startDate: "2026-01-08",
        adjustment: "NEXT",
    }), []);
});

test("16 第1稼働日を抽出する", () => {
    const result = due("2026-08-03", {
        adjustment: "NEXT",
        businessDay: 1,
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].period, "2026-08");
});

test("17 第3稼働日を抽出する", () => {
    const result = due("2026-08-05", {
        adjustment: "NEXT",
        businessDay: 3,
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].nominalDate, "2026-08-05");
});

test("18 存在しない第23稼働日は対象外", () => {
    assert.deepEqual(due("2026-02-27", {
        adjustment: "NEXT",
        businessDay: 23,
    }), []);
});

test("19 複数週分が同日に発生しても抽出する", () => {
    const holidays = Array.from(
        { length: 14 },
        (_, index) =>
            new Date(
                Date.UTC(2026, 0, 5 + index),
            ).toISOString().slice(0, 10),
    );

    const result = due("2026-01-19", {
        startDate: "2026-01-05",
        frequency: "WEEKLY",
        adjustment: "NEXT",
        holidays,
    });

    assert.deepEqual(
        result.map((item) => item.period),
        [
            "2026-01-05",
            "2026-01-12",
            "2026-01-19",
        ],
    );
});

test("20 複数期間の抽出結果を重複させない", () => {
    const result = due("2026-08-03", {
        adjustment: "NEXT",
        businessDay: 1,
    });

    assert.equal(result.length, 1);
    assert.equal(
        new Set(result.map((item) => item.period)).size,
        result.length,
    );
});

// ==================================================
// 3. 有効期間・自動生成有効化日
// ==================================================

test("21 停止中の定期支出は対象外", () => {
    assert.deepEqual(due("2026-02-01", {
        active: false,
    }), []);
});

test("22 開始日前は対象外", () => {
    assert.deepEqual(due("2026-02-01", {
        startDate: "2026-03-01",
    }), []);
});

test("23 終了日後の通常発生日は対象外", () => {
    assert.deepEqual(due("2026-03-01", {
        endDate: "2026-02-01",
    }), []);
});

test("24 終了日当日は対象とする", () => {
    assert.equal(due("2026-02-01", {
        endDate: "2026-02-01",
    }).length, 1);
});

test("25 自動生成有効化日前は対象外", () => {
    assert.deepEqual(
        due("2026-02-01", {}, "2026-02-02"),
        [],
    );
});

test("26 自動生成有効化日当日は対象とする", () => {
    assert.equal(
        due("2026-02-01", {}, "2026-02-01").length,
        1,
    );
});

test("27 前倒し日が有効化日前なら対象外", () => {
    assert.deepEqual(due("2026-07-31", {
        adjustment: "PREVIOUS",
    }, "2026-08-01"), []);
});

test("28 後ろ倒し日が有効化日以降なら対象", () => {
    const result = due("2027-01-04", {
        startDate: "2026-01-31",
        adjustment: "NEXT",
        holidays: ["2026-12-31"],
    }, "2027-01-01");

    assert.equal(result.length, 1);
    assert.equal(result[0].period, "2026-12");
});

test("29 終了日後への後ろ倒しを抽出する", () => {
    const result = due("2026-02-09", {
        startDate: "2026-01-08",
        endDate: "2026-02-08",
        adjustment: "NEXT",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].nominalDate, "2026-02-08");
});

// ==================================================
// 4. 異常系・祝日データ
// ==================================================

test("30 不正な自動生成対象日を拒否する", () => {
    assert.throws(
        () => due("2026-02-30"),
        /自動生成対象日が不正/,
    );
});

test("31 不正な自動生成有効化日を拒否する", () => {
    assert.throws(
        () => due("2026-02-01", {}, ""),
        /自動生成有効化日が不正/,
    );
});

test("32 不正な定期支出設定を拒否する", () => {
    assert.throws(
        () => due("2026-02-01", {
            frequency: "INVALID",
        }),
        /定期支出の設定を確認/,
    );
});

test("33 祝日データ未対応年の調整を拒否する", () => {
    assert.throws(
        () => due("2028-02-01", {
            adjustment: "NEXT",
        }),
        /祝日データが未更新/,
    );
});

test("34 固定日は祝日データ未対応年でも抽出する", () => {
    assert.equal(due("2028-02-01").length, 1);
});

test("35 不正な休業日を拒否する", () => {
    assert.throws(
        () => due("2026-02-01", {
            holidays: ["2026-02-30"],
        }),
        /定期支出の設定を確認/,
    );
});

test("36 ルールの開始日より前への前倒しを抽出する", () => {
    const result = due("2026-07-31", {
        startDate: "2026-08-01",
        adjustment: "PREVIOUS",
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].period, "2026-08");
});
