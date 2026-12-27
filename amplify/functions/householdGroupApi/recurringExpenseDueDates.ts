import { isJapanPublicHoliday } from "./japanPublicHolidays";

import {
    isRecurringDate,
    recurringToday,
    resolveRecurringDate,
} from "./recurringExpenseCalendar";

type Schedule = Parameters<typeof resolveRecurringDate>[0];

type ActiveSchedule = Schedule & {
    active: boolean;
};

export type RecurringExpenseDueDate =
    NonNullable<ReturnType<typeof resolveRecurringDate>>;

type DueDatesInput = {
    rule: ActiveSchedule;
    autoGenerationStartDate: string;
    targetDate?: string;
};

const DAY_MS = 86400000;

function shiftDate(date: string, days: number): string {
    const time = new Date(
        date + "T00:00:00Z",
    ).getTime();

    const shifted = new Date(
        time + days * DAY_MS,
    ).toISOString().slice(0, 10);

    if (!isRecurringDate(shifted)) {
        throw new Error("日付の探索範囲を超えました。");
    }

    return shifted;
}

function validateSchedule(rule: ActiveSchedule): void {
    if (
        !isRecurringDate(rule.startDate) ||
        (
            rule.endDate != null &&
            (
                !isRecurringDate(rule.endDate) ||
                rule.endDate < rule.startDate
            )
        ) ||
        !["WEEKLY", "MONTHLY", "YEARLY"].includes(
            rule.frequency,
        ) ||
        !["FIXED", "PREVIOUS", "NEXT"].includes(
            rule.adjustment,
        ) ||
        !Array.isArray(rule.holidays) ||
        rule.holidays.length > 366 ||
        rule.holidays.some(
            (date) => !isRecurringDate(date),
        ) ||
        (
            rule.businessDay != null &&
            (
                rule.frequency === "WEEKLY" ||
                rule.adjustment === "FIXED" ||
                !Number.isInteger(rule.businessDay) ||
                rule.businessDay < 1 ||
                rule.businessDay > 23
            )
        )
    ) {
        throw new Error("定期支出の設定を確認してください。");
    }
}

/**
 * 指定された日本時間の日付に発生する
 * 定期支出の一覧を返す。
 *
 * AWSへのアクセスやデータ登録は行わない。
 */
export function findRecurringExpenseDueDates({
    rule,
    autoGenerationStartDate,
    targetDate = recurringToday(),
}: DueDatesInput): RecurringExpenseDueDate[] {
    if (!isRecurringDate(targetDate)) {
        throw new Error("自動生成対象日が不正です。");
    }

    if (!isRecurringDate(autoGenerationStartDate)) {
        throw new Error("自動生成有効化日が不正です。");
    }

    // 停止中および有効化日前は生成しない。
    if (
        !rule.active ||
        targetDate < autoGenerationStartDate
    ) {
        return [];
    }

    validateSchedule(rule);

    const holidays = new Set(rule.holidays);

    function isBusinessDay(date: string): boolean {
        const weekday = new Date(
            date + "T00:00:00Z",
        ).getUTCDay();

        return (
            weekday !== 0 &&
            weekday !== 6 &&
            !holidays.has(date) &&
            !isJapanPublicHoliday(date)
        );
    }

    const occurrences = new Map<
        string,
        RecurringExpenseDueDate
    >();

    function collect(periodDate: string): void {
        if (
            periodDate < rule.startDate ||
            (
                rule.endDate &&
                periodDate > rule.endDate
            )
        ) {
            return;
        }

        const occurrence = resolveRecurringDate(
            rule,
            periodDate,
        );

        if (
            occurrence &&
            occurrence.scheduledDate === targetDate &&
            occurrence.scheduledDate >=
                autoGenerationStartDate
        ) {
            occurrences.set(
                occurrence.period,
                occurrence,
            );
        }
    }

    // 固定日は祝日判定を必要としない。
    if (rule.adjustment === "FIXED") {
        collect(targetDate);
        return [...occurrences.values()];
    }

    // 前倒し・後ろ倒しの場合、
    // 実際の発生日は必ず稼働日になる。
    if (!isBusinessDay(targetDate)) {
        return [];
    }

    // 基準日そのものが発生日の場合。
    collect(targetDate);

    // 第n稼働日は既に稼働日として計算される。
    // 休業期間を探索する必要はない。
    if (rule.businessDay != null) {
        return [...occurrences.values()];
    }

    // 前倒しの場合は未来側の連続休業日、
    // 後ろ倒しの場合は過去側の連続休業日を確認する。
    const direction =
        rule.adjustment === "PREVIOUS" ? 1 : -1;

    let candidate = targetDate;

    // 休業日の登録上限は366日。
    // 異常な探索を防ぐため安全上限を設ける。
    const maxSearchDays = 740;

    for (
        let offset = 1;
        offset <= maxSearchDays;
        offset++
    ) {
        candidate = shiftDate(candidate, direction);

        if (
            (
                direction === 1 &&
                rule.endDate &&
                candidate > rule.endDate
            ) ||
            (
                direction === -1 &&
                candidate < rule.startDate
            )
        ) {
            return [...occurrences.values()].sort(
                (a, b) =>
                    a.nominalDate.localeCompare(
                        b.nominalDate,
                    ),
            );
        }

        // 次の稼働日に到達したら探索終了。
        if (isBusinessDay(candidate)) {
            return [...occurrences.values()].sort(
                (a, b) =>
                    a.nominalDate.localeCompare(
                        b.nominalDate,
                    ),
            );
        }

        collect(candidate);
    }

    // 探索上限に達した場合は、
    // 不完全な結果を返さずエラーにする。
    throw new Error(
        "定期支出の発生日探索範囲を超えました。",
    );
}
