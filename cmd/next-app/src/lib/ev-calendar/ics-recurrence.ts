import { Temporal } from '@js-temporal/polyfill';
import type { IcsDateValue, IcsEvent } from './ics-parse';

// Expands timed VEVENTs into concrete instances inside the forecast window, in wall-clock time
// of each event's own zone (so a 9 AM weekly meeting stays at 9 AM across DST). Recurrence is
// bounded three ways: rules without COUNT jump straight to the window, every rule stops after
// MAX_RULE_ITERATIONS periods, and the whole calendar stops at MAX_INSTANCES. Rule parts this
// expander does not implement mark the event unsupported instead of guessing.

export const FORECAST_DAYS_BEFORE = 1;
export const FORECAST_DAYS_AFTER = 10;
export const MAX_RULE_ITERATIONS = 1_000;
export const MAX_INSTANCES = 2_000;

export interface CalendarWindow {
    /** Inclusive. */
    start: Temporal.Instant;
    /** Exclusive. */
    end: Temporal.Instant;
    timeZone: string;
}

/** `[start of (today - 1 day), start of (today + 11 days))` in the site's zone: yesterday through today + 10. */
export function forecastWindow(now: Temporal.Instant, timeZone: string): CalendarWindow {
    const today = now.toZonedDateTimeISO(timeZone).toPlainDate();
    return {
        start: today.subtract({ days: FORECAST_DAYS_BEFORE }).toZonedDateTime({ timeZone }).toInstant(),
        end: today.add({ days: FORECAST_DAYS_AFTER + 1 }).toZonedDateTime({ timeZone }).toInstant(),
        timeZone,
    };
}

export interface EventInstance {
    event: IcsEvent;
    start: Temporal.ZonedDateTime;
    end: Temporal.ZonedDateTime;
    /** The instance's original start (its RECURRENCE-ID) as an ISO instant; stable across edits. */
    recurrenceKey: string;
}

export interface ExpansionStats {
    allDay: number;
    unsupportedRecurrence: number;
    cancelled: number;
    /** True when MAX_INSTANCES or a rule's iteration cap cut expansion short. */
    capped: boolean;
}

export interface ExpansionResult {
    instances: EventInstance[];
    stats: ExpansionStats;
}

// Outlook publishes Windows zone names; map the common ones. Anything else falls back to the site zone.
const WINDOWS_ZONES: Readonly<Record<string, string>> = {
    'pacific standard time': 'America/Los_Angeles',
    'mountain standard time': 'America/Denver',
    'us mountain standard time': 'America/Phoenix',
    'central standard time': 'America/Chicago',
    'eastern standard time': 'America/New_York',
    'us eastern standard time': 'America/Indiana/Indianapolis',
    'alaskan standard time': 'America/Anchorage',
    'hawaiian standard time': 'Pacific/Honolulu',
    'atlantic standard time': 'America/Halifax',
    'newfoundland standard time': 'America/St_Johns',
    'gmt standard time': 'Europe/London',
    'w. europe standard time': 'Europe/Berlin',
    'romance standard time': 'Europe/Paris',
    'central europe standard time': 'Europe/Budapest',
    'aus eastern standard time': 'Australia/Sydney',
    'e. australia standard time': 'Australia/Brisbane',
    'aus central standard time': 'Australia/Darwin',
    'cen. australia standard time': 'Australia/Adelaide',
    'w. australia standard time': 'Australia/Perth',
    'new zealand standard time': 'Pacific/Auckland',
    'fle standard time': 'Europe/Helsinki',
    'gtb standard time': 'Europe/Athens',
    'india standard time': 'Asia/Kolkata',
    'tokyo standard time': 'Asia/Tokyo',
    'china standard time': 'Asia/Shanghai',
    'singapore standard time': 'Asia/Singapore',
    'korea standard time': 'Asia/Seoul',
    'taipei standard time': 'Asia/Taipei',
    'e. south america standard time': 'America/Sao_Paulo',
    'sa pacific standard time': 'America/Bogota',
    'central standard time (mexico)': 'America/Mexico_City',
    'utc': 'UTC',
};

function isValidZone(zone: string): boolean {
    try {
        Temporal.Now.instant().toZonedDateTimeISO(zone);
        return true;
    } catch {
        return false;
    }
}

/** Resolves a TZID (IANA, `/vendor/.../Area/City`, or a Windows name) to an IANA zone, or the fallback. */
export function resolveTimeZone(tzid: string | null, fallback: string): string {
    if (!tzid) return fallback;
    const trimmed = tzid.trim();
    if (isValidZone(trimmed)) return trimmed;
    const areaCity = /([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/.exec(trimmed)?.[1];
    if (areaCity && isValidZone(areaCity)) return areaCity;
    const windows = WINDOWS_ZONES[trimmed.toLowerCase()];
    return windows ?? fallback;
}

/** A DATE-TIME value as a zoned time; floating values use `zone`. */
function zonedFrom(value: Extract<IcsDateValue, { kind: 'datetime' }>, zone: string): Temporal.ZonedDateTime {
    if (value.utc) return value.local.toZonedDateTime('UTC').withTimeZone(zone);
    return value.local.toZonedDateTime(zone, { disambiguation: 'compatible' });
}

// --- RRULE ---

type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
const WEEKDAYS: Readonly<Record<string, number>> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const SUPPORTED_PARTS = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS', 'WKST']);

interface ByDay {
    weekday: number;
    /** Nth occurrence in the month (negative from the end); null for every such weekday. */
    ordinal: number | null;
}

interface Rule {
    freq: Frequency;
    interval: number;
    count: number | null;
    until: IcsDateValue | null;
    byDay: ByDay[];
    byMonthDay: number[];
    byMonth: number[];
    /** 1-based positions (negative from the end) picked from each period's dates; empty = all. */
    bySetPos: number[];
    weekStart: number;
}

function parseIntList(value: string, min: number, max: number): number[] | null {
    const out: number[] = [];
    for (const part of value.split(',')) {
        const parsed = Number(part);
        if (!Number.isInteger(parsed) || parsed === 0 || Math.abs(parsed) > max || parsed < -max || (parsed > 0 && parsed < min)) return null;
        out.push(parsed);
    }
    return out;
}

/** Parses an RRULE, or returns null when it uses parts this expander does not implement. */
export function parseRule(raw: string): Rule | null {
    const parts = new Map<string, string>();
    for (const piece of raw.split(';')) {
        const eq = piece.indexOf('=');
        if (eq <= 0) continue;
        parts.set(piece.slice(0, eq).trim().toUpperCase(), piece.slice(eq + 1).trim().toUpperCase());
    }
    for (const key of parts.keys()) if (!SUPPORTED_PARTS.has(key)) return null;
    const freq = parts.get('FREQ');
    if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;

    const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1;
    if (!Number.isInteger(interval) || interval < 1 || interval > 1000) return null;
    const count = parts.has('COUNT') ? Number(parts.get('COUNT')) : null;
    if (count !== null && (!Number.isInteger(count) || count < 1)) return null;
    let until: IcsDateValue | null = null;
    if (parts.has('UNTIL')) {
        // UNTIL never carries a TZID; a non-Z time is floating in the event's zone.
        const raw = parts.get('UNTIL')!;
        until = /^\d{8}$/.test(raw) ? parseUntilDate(raw) : parseUntilDateTime(raw);
        if (!until) return null;
    }

    const byDay: ByDay[] = [];
    if (parts.has('BYDAY')) {
        for (const token of parts.get('BYDAY')!.split(',')) {
            const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(token.trim());
            if (!match) return null;
            const ordinal = match[1] ? Number(match[1]) : null;
            if (ordinal !== null && (ordinal === 0 || Math.abs(ordinal) > 5)) return null;
            byDay.push({ weekday: WEEKDAYS[match[2]], ordinal });
        }
    }
    const byMonthDay = parts.has('BYMONTHDAY') ? parseIntList(parts.get('BYMONTHDAY')!, 1, 31) : [];
    const byMonth = parts.has('BYMONTH') ? parseIntList(parts.get('BYMONTH')!, 1, 12) : [];
    // Outlook writes "first Tuesday" as BYDAY=TU;BYSETPOS=1 rather than BYDAY=1TU.
    const bySetPos = parts.has('BYSETPOS') ? parseIntList(parts.get('BYSETPOS')!, 1, 366) : [];
    if (!byMonthDay || !byMonth || !bySetPos || byMonth.some(m => m < 0)) return null;
    const weekStart = WEEKDAYS[parts.get('WKST') ?? 'MO'];
    if (!weekStart) return null;

    // Combinations RFC 5545 forbids, or that only make sense with BYYEARDAY.
    const hasOrdinal = byDay.some(d => d.ordinal !== null);
    if (hasOrdinal && (freq === 'DAILY' || freq === 'WEEKLY')) return null;
    if (hasOrdinal && freq === 'YEARLY' && byMonth.length === 0) return null;
    if (byMonthDay.length > 0 && freq === 'WEEKLY') return null;

    return { freq, interval, count, until, byDay, byMonthDay, byMonth, bySetPos, weekStart };
}

/** Whether a rule's UNTIL (read even when the rest of the rule is unsupported) is before `start`. */
function ruleEndedBefore(raw: string, start: Temporal.Instant, zone: string): boolean {
    const value = /(?:^|;)\s*UNTIL=([^;]+)/i.exec(raw)?.[1].trim().toUpperCase();
    if (!value) return false;
    const until = /^\d{8}$/.test(value) ? parseUntilDate(value) : parseUntilDateTime(value);
    if (!until) return false;
    if (until.kind === 'date') return Temporal.PlainDate.compare(until.date, start.toZonedDateTimeISO(zone).toPlainDate()) < 0;
    const end = until.utc ? until.local.toZonedDateTime('UTC') : until.local.toZonedDateTime(zone, { disambiguation: 'compatible' });
    return Temporal.Instant.compare(end.toInstant(), start) < 0;
}

/** An impossible date (`20260230`) makes the rule unsupported rather than failing the calendar. */
function parseUntilDate(raw: string): IcsDateValue | null {
    try {
        return {
            kind: 'date',
            date: Temporal.PlainDate.from(
                { year: Number(raw.slice(0, 4)), month: Number(raw.slice(4, 6)), day: Number(raw.slice(6, 8)) },
                { overflow: 'reject' },
            ),
        };
    } catch {
        return null;
    }
}

function parseUntilDateTime(raw: string): IcsDateValue | null {
    const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(raw);
    if (!match) return null;
    try {
        return {
            kind: 'datetime',
            local: Temporal.PlainDateTime.from({
                year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
                hour: Number(match[4]), minute: Number(match[5]), second: Math.min(59, Number(match[6])),
            }, { overflow: 'reject' }),
            utc: match[7] === 'Z',
            tzid: null,
        };
    } catch {
        return null;
    }
}

function weekStartOf(date: Temporal.PlainDate, weekStart: number): Temporal.PlainDate {
    return date.subtract({ days: (date.dayOfWeek - weekStart + 7) % 7 });
}

function monthDays(year: number, month: number, rule: Rule, fallbackDay: number): Temporal.PlainDate[] {
    const first = Temporal.PlainDate.from({ year, month, day: 1 });
    const days = first.daysInMonth;
    const resolveMonthDay = (day: number) => (day > 0 ? day : days + day + 1);
    let candidates: number[];
    if (rule.byDay.length > 0) {
        candidates = [];
        for (const { weekday, ordinal } of rule.byDay) {
            const firstOfWeekday = 1 + ((weekday - first.dayOfWeek + 7) % 7);
            const all: number[] = [];
            for (let day = firstOfWeekday; day <= days; day += 7) all.push(day);
            if (ordinal === null) candidates.push(...all);
            else {
                const pick = ordinal > 0 ? all[ordinal - 1] : all[all.length + ordinal];
                if (pick !== undefined) candidates.push(pick);
            }
        }
        if (rule.byMonthDay.length > 0) {
            const allowed = new Set(rule.byMonthDay.map(resolveMonthDay));
            candidates = candidates.filter(day => allowed.has(day));
        }
    } else if (rule.byMonthDay.length > 0) {
        candidates = rule.byMonthDay.map(resolveMonthDay);
    } else {
        candidates = [fallbackDay];
    }
    return [...new Set(candidates)]
        .filter(day => day >= 1 && day <= days)
        .sort((a, b) => a - b)
        .map(day => first.with({ day }));
}

/** Dates for the period starting at `periodIndex` intervals after the first, after BYSETPOS. */
function periodDates(rule: Rule, anchor: Temporal.PlainDate, periodIndex: number): Temporal.PlainDate[] {
    const dates = periodCandidates(rule, anchor, periodIndex);
    if (rule.bySetPos.length === 0) return dates;
    const picked = rule.bySetPos
        .map(position => dates[position > 0 ? position - 1 : dates.length + position])
        .filter((date): date is Temporal.PlainDate => date !== undefined);
    return [...new Map(picked.map(date => [date.toString(), date])).values()].sort(Temporal.PlainDate.compare);
}

/** Candidate dates (sorted) for one period, before BYSETPOS. */
function periodCandidates(rule: Rule, anchor: Temporal.PlainDate, periodIndex: number): Temporal.PlainDate[] {
    const step = periodIndex * rule.interval;
    const monthAllowed = (date: Temporal.PlainDate) => rule.byMonth.length === 0 || rule.byMonth.includes(date.month);
    switch (rule.freq) {
        case 'DAILY': {
            const date = anchor.add({ days: step });
            const dayAllowed = rule.byDay.length === 0 || rule.byDay.some(d => d.weekday === date.dayOfWeek);
            const monthDayAllowed = rule.byMonthDay.length === 0
                || rule.byMonthDay.some(d => (d > 0 ? d : date.daysInMonth + d + 1) === date.day);
            return monthAllowed(date) && dayAllowed && monthDayAllowed ? [date] : [];
        }
        case 'WEEKLY': {
            const weekStart = weekStartOf(anchor, rule.weekStart).add({ weeks: step });
            const weekdays = rule.byDay.length > 0 ? rule.byDay.map(d => d.weekday) : [anchor.dayOfWeek];
            return [...new Set(weekdays)]
                .map(weekday => weekStart.add({ days: (weekday - rule.weekStart + 7) % 7 }))
                .filter(monthAllowed)
                .sort(Temporal.PlainDate.compare);
        }
        case 'MONTHLY': {
            const month = anchor.with({ day: 1 }).add({ months: step });
            if (!monthAllowed(month)) return [];
            return monthDays(month.year, month.month, rule, anchor.day);
        }
        case 'YEARLY': {
            const year = anchor.year + step;
            // Without BYMONTH, BYDAY or BYMONTHDAY apply to every month of the year (RFC 5545 §3.3.10);
            // with neither, the rule repeats on DTSTART's month and day.
            const everyMonth = rule.byDay.length > 0 || rule.byMonthDay.length > 0;
            const months = rule.byMonth.length > 0
                ? [...rule.byMonth].sort((a, b) => a - b)
                : everyMonth ? ALL_MONTHS : [anchor.month];
            return months.flatMap(month => monthDays(year, month, rule, anchor.day));
        }
    }
}

/** First calendar day of a period, for the window-end stop check. */
function periodStart(rule: Rule, anchor: Temporal.PlainDate, periodIndex: number): Temporal.PlainDate {
    const step = periodIndex * rule.interval;
    switch (rule.freq) {
        case 'DAILY': return anchor.add({ days: step });
        case 'WEEKLY': return weekStartOf(anchor, rule.weekStart).add({ weeks: step });
        case 'MONTHLY': return anchor.with({ day: 1 }).add({ months: step });
        case 'YEARLY': return anchor.with({ month: 1, day: 1 }).add({ years: step });
    }
}

/** Whole periods from the anchor to `date`, so rules without COUNT can skip history. */
function periodsUntil(rule: Rule, anchor: Temporal.PlainDate, date: Temporal.PlainDate): number {
    switch (rule.freq) {
        case 'DAILY': return anchor.until(date, { largestUnit: 'days' }).days;
        case 'WEEKLY': return Math.floor(weekStartOf(anchor, rule.weekStart).until(weekStartOf(date, rule.weekStart), { largestUnit: 'days' }).days / 7);
        case 'MONTHLY': return (date.year - anchor.year) * 12 + (date.month - anchor.month);
        case 'YEARLY': return date.year - anchor.year;
    }
}

function isAfterUntil(start: Temporal.ZonedDateTime, until: IcsDateValue | null): boolean {
    if (!until) return false;
    if (until.kind === 'date') return Temporal.PlainDate.compare(start.toPlainDate(), until.date) > 0;
    if (until.utc) return Temporal.Instant.compare(start.toInstant(), until.local.toZonedDateTime('UTC').toInstant()) > 0;
    return Temporal.PlainDateTime.compare(start.toPlainDateTime(), until.local) > 0;
}

/**
 * Original start times of a recurring master within the window, honoring COUNT and UNTIL from
 * DTSTART. Returns null for an unsupported rule; `capped` reports a hit iteration cap.
 */
function ruleStarts(
    rule: Rule,
    dtstart: Temporal.ZonedDateTime,
    window: CalendarWindow,
    zone: string,
    /** DTSTART's written time; differs from `dtstart` when DTSTART itself falls in a DST gap. */
    time: Temporal.PlainTime = dtstart.toPlainTime(),
): { starts: Temporal.ZonedDateTime[]; capped: boolean } {
    const anchor = dtstart.toPlainDate();
    const windowStartDate = window.start.toZonedDateTimeISO(zone).toPlainDate();
    const windowEndDate = window.end.toZonedDateTimeISO(zone).toPlainDate();
    const starts: Temporal.ZonedDateTime[] = [];
    // DTSTART is always the first instance, even when the rule would not generate it.
    let emitted = 1;
    if (inWindow(dtstart, window)) starts.push(dtstart);

    let period = 0;
    if (rule.count === null && Temporal.PlainDate.compare(windowStartDate, anchor) > 0) {
        // Back one extra period so events that straddle the window start are not skipped.
        period = Math.max(0, Math.floor(periodsUntil(rule, anchor, windowStartDate) / rule.interval) - 1);
    }
    for (let iterations = 0; iterations < MAX_RULE_ITERATIONS; iterations += 1, period += 1) {
        const dates = periodDates(rule, anchor, period);
        for (const date of dates) {
            if (Temporal.PlainDate.compare(date, windowEndDate) > 0) return { starts, capped: false };
            const wallClock = date.toPlainDateTime(time);
            const start = wallClock.toZonedDateTime(zone, { disambiguation: 'compatible' });
            // A time skipped by a spring-forward change does not exist: RFC 5545 ignores the instance
            // and does not count it toward COUNT.
            if (!start.toPlainDateTime().equals(wallClock)) continue;
            if (Temporal.ZonedDateTime.compare(start, dtstart) <= 0) continue;
            if (isAfterUntil(start, rule.until)) return { starts, capped: false };
            if (rule.count !== null && emitted >= rule.count) return { starts, capped: false };
            emitted += 1;
            if (inWindow(start, window)) starts.push(start);
        }
        // Each period moves forward at least a day, so this bounds rules whose dates are all filtered out.
        if (Temporal.PlainDate.compare(periodStart(rule, anchor, period), windowEndDate) > 0) {
            return { starts, capped: false };
        }
    }
    return { starts, capped: true };
}

function inWindow(start: Temporal.ZonedDateTime, window: CalendarWindow): boolean {
    const instant = start.toInstant();
    return Temporal.Instant.compare(instant, window.start) >= 0 && Temporal.Instant.compare(instant, window.end) < 0;
}

function sameStart(a: Temporal.ZonedDateTime, b: IcsDateValue, zone: string): boolean {
    if (b.kind === 'date') return Temporal.PlainDate.compare(a.toPlainDate(), b.date) === 0;
    const other = zonedFrom(b, resolveTimeZone(b.tzid, zone));
    return Temporal.Instant.compare(a.toInstant(), other.toInstant()) === 0;
}

function eventDuration(event: IcsEvent, start: Temporal.ZonedDateTime, zone: string): Temporal.Duration {
    if (event.dtend?.kind === 'datetime') {
        const end = zonedFrom(event.dtend, resolveTimeZone(event.dtend.tzid, zone));
        if (Temporal.ZonedDateTime.compare(end, start) > 0) return start.until(end, { largestUnit: 'hours' });
    }
    if (event.duration && event.duration.sign > 0) return event.duration;
    return new Temporal.Duration();
}

/**
 * Expands every timed event into instances starting inside `window`, applying RRULE, RDATE,
 * EXDATE and RECURRENCE-ID overrides. All-day and cancelled events are counted, not returned.
 */
export function expandEvents(events: readonly IcsEvent[], window: CalendarWindow): ExpansionResult {
    const stats: ExpansionStats = { allDay: 0, unsupportedRecurrence: 0, cancelled: 0, capped: false };
    const instances: EventInstance[] = [];

    // Overrides replace the master's generated instance with the same original start.
    const overridesByUid = new Map<string, IcsEvent[]>();
    const masters: IcsEvent[] = [];
    for (const event of events) {
        if (event.recurrenceId) {
            const list = overridesByUid.get(event.uid) ?? [];
            list.push(event);
            overridesByUid.set(event.uid, list);
        } else masters.push(event);
    }

    const push = (instance: EventInstance): boolean => {
        if (instances.length >= MAX_INSTANCES) {
            stats.capped = true;
            return false;
        }
        instances.push(instance);
        return true;
    };

    const emitSingle = (event: IcsEvent, recurrenceKey: Temporal.ZonedDateTime | null): boolean => {
        if (event.status === 'CANCELLED') {
            stats.cancelled += 1;
            return true;
        }
        if (event.dtstart.kind === 'date') {
            stats.allDay += 1;
            return true;
        }
        const zone = resolveTimeZone(event.dtstart.tzid, window.timeZone);
        const start = zonedFrom(event.dtstart, zone).withTimeZone(window.timeZone);
        if (!inWindow(start, window)) return true;
        const end = start.add(eventDuration(event, start, zone));
        return push({ event, start, end, recurrenceKey: (recurrenceKey ?? start).toInstant().toString() });
    };

    for (const master of masters) {
        const overrides = overridesByUid.get(master.uid) ?? [];
        overridesByUid.delete(master.uid);
        if (master.dtstart.kind === 'date') {
            stats.allDay += 1;
            continue;
        }
        if (master.status === 'CANCELLED') {
            stats.cancelled += 1;
            continue;
        }
        if (!master.rrule && master.rdates.length === 0) {
            if (!emitSingle(master, null)) return { instances, stats };
            continue;
        }
        // Ranged overrides (this and future) rewrite the rest of the series; not supported, so the
        // series is reported rather than forecast from the unedited rule.
        if (overrides.some(override => override.thisAndFuture)) {
            stats.unsupportedRecurrence += 1;
            continue;
        }

        // A UTC DTSTART repeats at the same UTC time (RFC 5545), so it expands in UTC, not the site zone.
        const zone = master.dtstart.utc ? 'UTC' : resolveTimeZone(master.dtstart.tzid, window.timeZone);
        const dtstart = zonedFrom(master.dtstart, zone);
        let starts: Temporal.ZonedDateTime[] = [];
        if (master.rrule) {
            const rule = parseRule(master.rrule);
            if (!rule) {
                // A rule that ended before the window cannot produce trips, supported or not.
                if (!ruleEndedBefore(master.rrule, window.start, zone)) stats.unsupportedRecurrence += 1;
                continue;
            }
            const result = ruleStarts(rule, dtstart, window, zone, master.dtstart.local.toPlainTime());
            if (result.capped) stats.capped = true;
            starts = result.starts;
        } else if (inWindow(dtstart, window)) {
            starts = [dtstart];
        }
        for (const rdate of master.rdates) {
            if (rdate.kind !== 'datetime') continue;
            // Same moment, whatever zone the RDATE names: compare instants (ZonedDateTime.equals also
            // compares zones), and keep the series zone so wall-clock math stays consistent.
            const extra = zonedFrom(rdate, resolveTimeZone(rdate.tzid, zone)).withTimeZone(zone);
            const instant = extra.toInstant();
            if (inWindow(extra, window) && !starts.some(s => s.toInstant().equals(instant))) starts.push(extra);
        }
        starts = starts
            .filter(start => !master.exdates.some(exdate => sameStart(start, exdate, zone)))
            .filter(start => !overrides.some(o => o.recurrenceId && sameStart(start, o.recurrenceId, zone)));

        const duration = eventDuration(master, dtstart, zone);
        for (const start of starts.sort(Temporal.ZonedDateTime.compare)) {
            const local = start.withTimeZone(window.timeZone);
            if (!push({ event: master, start: local, end: local.add(duration), recurrenceKey: start.toInstant().toString() })) {
                return { instances, stats };
            }
        }
        for (const override of overrides) {
            const original = override.recurrenceId!;
            const key = original.kind === 'datetime' ? zonedFrom(original, resolveTimeZone(original.tzid, zone)) : null;
            if (!emitSingle(override, key)) return { instances, stats };
        }
    }

    // Overrides whose master is missing from the feed stand alone.
    for (const orphans of overridesByUid.values()) {
        for (const override of orphans) {
            const original = override.recurrenceId!;
            const key = original.kind === 'datetime'
                ? zonedFrom(original, resolveTimeZone(original.tzid, window.timeZone))
                : null;
            if (!emitSingle(override, key)) return { instances, stats };
        }
    }

    instances.sort((a, b) => Temporal.ZonedDateTime.compare(a.start, b.start));
    return { instances, stats };
}
