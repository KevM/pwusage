import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { dayIsFinal } from './day-records';
import type { DayVersion, EnergyHistoryDay } from './prototypes/compact-history-store';

/**
 * Browser caching for `GET /api/site/[id]/days` (calendar reads only; `changedSince` syncs and fills stay
 * `no-store`). The ETag versions a response from row metadata, so a revalidation that matches answers 304
 * without reading a payload from Postgres or R2.
 */

/**
 * How long a browser may reuse an all-final past range without asking. A final day is rewritten only by
 * rare events (an admin re-import, a re-auth refetch of a given-up day); a day bounds how long such a
 * rewrite can stay hidden, and the History page forces revalidation when its own sync changes days.
 */
export const DAY_RECORDS_FINAL_MAX_AGE_SECONDS = 86_400;
export const DAY_RECORDS_FINAL_CACHE_CONTROL = `private, max-age=${DAY_RECORDS_FINAL_MAX_AGE_SECONDS}`;
/** Anything that can still change: stored, but revalidated with the ETag on every use. */
export const DAY_RECORDS_REVALIDATE_CACHE_CONTROL = 'private, no-cache';
/** The session cookie selects the user; a cached response must never answer another session. */
export const DAY_RECORDS_VARY = 'Cookie';

/**
 * Bump when the JSON a version maps to changes shape or rounding (the response `version` field, or how
 * `dayRecordJson` renders the same samples), so old cached bodies stop matching.
 */
const ETAG_SCHEME = 'days-v1';
const TODAY_REFRESH_ETAG_SCHEME = 'today-refresh-v1';

export interface DayRecordsEtagInput {
    siteId: string;
    timeZone: string;
    /** First site-local date of the page (YYYY-MM-DD). */
    from: string;
    /** Last site-local date of the page, inclusive: dates without a version are served as `missing`. */
    through: string;
    nextFrom: string | null;
    /** First site-local date that can hold data (YYYY-MM-DD); the body carries it. */
    historyStart?: string;
    versions: readonly DayVersion[];
}

export interface TodayRefreshEtagInput {
    siteId: string;
    timeZone: string;
    /** Site-local date for today (YYYY-MM-DD). */
    day: string;
    versions: readonly DayVersion[];
}

/** A strong ETag over everything the page's JSON depends on. */
export function dayRecordsEtag(input: DayRecordsEtagInput): string {
    const hash = createHash('sha256');
    hash.update(JSON.stringify([ETAG_SCHEME, input.siteId, input.timeZone, input.from, input.through, input.nextFrom, input.historyStart ?? null]));
    for (const v of input.versions) {
        hash.update(JSON.stringify([
            +v.dayStart, v.status, v.fetchedAt ? +v.fetchedAt : null, v.expectedSlots, v.revision, v.payloadChecksum,
            versionIsFinal(v),
        ]));
    }
    return `"${hash.digest('base64url')}"`;
}

/**
 * Content-based revision tag for `POST /api/site/[id]/days/today/refresh` (and SSR `todayEtag`
 * seeding). Unlike `dayRecordsEtag`, this excludes `fetchedAt`: a forced refresh that finds no new
 * samples still bumps `fetched_at` in Postgres (needed for `isDayFetchFinal`), and clients shouldn't
 * re-download today's full day record when samples, status, and finalization state haven't changed.
 */
export function todayRefreshEtag(input: TodayRefreshEtagInput): string {
    const hash = createHash('sha256');
    hash.update(JSON.stringify([TODAY_REFRESH_ETAG_SCHEME, input.siteId, input.timeZone, input.day]));
    for (const v of input.versions) {
        hash.update(JSON.stringify([
            +v.dayStart, v.status, v.expectedSlots, v.revision, v.payloadChecksum,
            versionIsFinal(v),
        ]));
    }
    return `"${hash.digest('base64url')}"`;
}

function versionIsFinal(v: DayVersion): boolean {
    return dayIsFinal(v, v.settledEmpty ? new Set([+v.dayStart]) : new Set());
}

/** Final past days can be reused for a while; a range with an unfinished, missing or current day is revalidated each time. */
export function dayRecordsCacheControl(params: { from: string; through: string; today: string; versions: readonly DayVersion[] }): string {
    const { from, through, today, versions } = params;
    const last = Temporal.PlainDate.from(through);
    const dayCount = Temporal.PlainDate.from(from).until(last, { largestUnit: 'days' }).days + 1;
    const settled = Temporal.PlainDate.compare(last, Temporal.PlainDate.from(today)) < 0
        && versions.length === dayCount
        && versions.every(versionIsFinal);
    return settled ? DAY_RECORDS_FINAL_CACHE_CONTROL : DAY_RECORDS_REVALIDATE_CACHE_CONTROL;
}

/** `If-None-Match` uses the weak comparison (RFC 9110 §13.1.2): a `W/` prefix still matches. */
export function ifNoneMatchMatches(header: string | null, etag: string): boolean {
    if (!header) return false;
    if (header.trim() === '*') return true;
    return header.split(',').some(candidate => candidate.trim().replace(/^W\//, '') === etag);
}

/**
 * Whether the payload read returned exactly the versioned days. The two reads are separate statements, so a
 * day refetched between them would pair one version's ETag with another's body; such a response is sent
 * uncached instead. Every rewrite that changes samples also changes `fetched_at` or `status`, so this
 * catches it.
 */
export function versionsMatchRows(
    versions: readonly DayVersion[], rows: readonly Pick<EnergyHistoryDay, 'dayStart' | 'status' | 'fetchedAt' | 'expectedSlots'>[],
): boolean {
    if (versions.length !== rows.length) return false;
    return versions.every((v, i) => {
        const row = rows[i];
        return +v.dayStart === +row.dayStart && v.status === row.status && v.expectedSlots === row.expectedSlots
            && (v.fetchedAt ? +v.fetchedAt : null) === (row.fetchedAt ? +row.fetchedAt : null);
    });
}
