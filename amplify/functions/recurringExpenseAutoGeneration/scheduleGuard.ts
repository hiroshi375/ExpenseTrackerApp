type RuleTimestamps = {
    createdAt?: string | null;
    updatedAt?: string | null;
};

export type ScheduleGuardResult =
    | "ELIGIBLE"
    | "INVALID_TIMESTAMPS"
    | "CREATED_AFTER_SCHEDULE"
    | "UPDATED_AFTER_SCHEDULE";

// UTC形式の日時を厳密に検証する。
export function parseScheduledTimestamp(
    value: unknown,
): number | undefined {
    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
            .test(value)
    ) {
        return undefined;
    }

    const timestamp = Date.parse(value);

    if (!Number.isFinite(timestamp)) {
        return undefined;
    }

    const normalized = value.includes(".")
        ? value
        : value.replace(/Z$/, ".000Z");

    if (
        new Date(timestamp).toISOString() !== normalized
    ) {
        return undefined;
    }

    return timestamp;
}

// 実行予定時点に存在していたルールか確認する。
export function checkRuleSchedule(
    rule: RuleTimestamps,
    scheduledTime: string,
): ScheduleGuardResult {
    const scheduled =
        parseScheduledTimestamp(scheduledTime);

    const created =
        parseScheduledTimestamp(rule.createdAt);

    const updated =
        parseScheduledTimestamp(rule.updatedAt);

    // 日時不明・不正・前後関係の矛盾は許可しない。
    if (
        scheduled === undefined ||
        created === undefined ||
        updated === undefined ||
        updated < created
    ) {
        return "INVALID_TIMESTAMPS";
    }

    // 実行予定日時より後に作成されたルール。
    if (created > scheduled) {
        return "CREATED_AFTER_SCHEDULE";
    }

    // 実行予定日時より後に変更されたルール。
    if (updated > scheduled) {
        return "UPDATED_AFTER_SCHEDULE";
    }

    return "ELIGIBLE";
}
