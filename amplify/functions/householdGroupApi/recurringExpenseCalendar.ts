import { isJapanPublicHoliday } from "./japanPublicHolidays";

export function isRecurringDate(value: string) {
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

type Schedule = {
    startDate: string; endDate?: string | null; frequency: string; adjustment: string;
    businessDay?: number | null; holidays: string[];
};
const dayMs = 86400000;
const iso = (date: Date) => date.toISOString().slice(0, 10);
const at = (date: string) => new Date(date + "T00:00:00Z");

export function resolveRecurringDate(rule: Schedule, periodDate: string) {
    if (!isRecurringDate(periodDate) || periodDate < rule.startDate.slice(0, 4) + "-01-01") return;
    const holidays = new Set(rule.holidays);
    const business = (date: Date) => date.getUTCDay() !== 0 && date.getUTCDay() !== 6 && !holidays.has(iso(date))
        && !isJapanPublicHoliday(iso(date));
    const [year, month, day] = periodDate.split("-").map(Number);
    const [, anchorMonth, anchorDay] = rule.startDate.split("-").map(Number);
    let nominal: Date;
    let period: string;
    if (rule.frequency === "WEEKLY") {
        if ((at(periodDate).getTime() - at(rule.startDate).getTime()) % (7 * dayMs) !== 0) return;
        nominal = at(periodDate);
        period = iso(new Date(nominal.valueOf() - ((nominal.getUTCDay() + 6) % 7) * dayMs));
    } else {
        const targetMonth = rule.frequency === "YEARLY" ? anchorMonth : month;
        if (rule.frequency === "YEARLY" && month !== anchorMonth) return;
        const last = new Date(Date.UTC(year, targetMonth, 0)).getUTCDate();
        nominal = new Date(Date.UTC(year, targetMonth - 1, Math.min(anchorDay, last)));
        period = rule.frequency === "YEARLY" ? String(year) : periodDate.slice(0, 7);
        if (rule.businessDay != null) {
            let count = 0;
            let found = false;
            for (let n = 1; n <= last; n++) {
                const date = new Date(Date.UTC(year, targetMonth - 1, n));
                if (business(date) && ++count === rule.businessDay) {
                    nominal = date;
                    found = true;
                    break;
                }
            }
            if (!found) return;
        } else if (day !== nominal.getUTCDate()) {
            return;
        }
    }
    if (iso(nominal) < rule.startDate || (rule.endDate && iso(nominal) > rule.endDate)) return;
    const scheduled = new Date(nominal);
    if (rule.adjustment !== "FIXED") {
        const direction = rule.adjustment === "PREVIOUS" ? -1 : 1;
        while (!business(scheduled)) scheduled.setUTCDate(scheduled.getUTCDate() + direction);
    }
    return { period, nominalDate: iso(nominal), scheduledDate: iso(scheduled) };
}

export function recurringToday(now = Date.now()) {
    return new Date(now + 9 * 3600000).toISOString().slice(0, 10);
}

export function nextRecurringDate(rule: Schedule, today = recurringToday()) {
    const now = at(today).valueOf();
    const first = Math.max(at(rule.startDate).valueOf(), now - 370 * dayMs);
    const last = Math.max(first, now) + 370 * dayMs;
    let next: string | undefined;
    for (let time = first; time <= last; time += dayMs) {
        if (next && time > at(next).valueOf() + 370 * dayMs) break;
        const date = iso(new Date(time));
        if (rule.endDate && date > rule.endDate) break;
        try {
            const planned = resolveRecurringDate(rule, date)?.scheduledDate;
            if (planned && planned >= today && (!next || planned < next)) next = planned;
        } catch (error) {
            if (next) return next;
            throw error;
        }
    }
    return next;
}
