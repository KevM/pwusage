/**
 * Client side of `POST /api/site/[id]/days`: fills past complete days around
 * the viewed date first, then the rest of the billing period (chunked to <= 92
 * days), and reports stored-history changes.
 *
 * The page is refreshed only from `onHistoryChanged`, which fires at most once
 * per request and only when stored history actually changed (newly filled days
 * or a day whose `fetchedAt`/status moved). An already-covered period or a
 * failed request with nothing written causes no refresh.
 */

import type { DayRecordJson } from './day-records';

export type SyncStatus = 'checking' | 'active';

export interface DayFillRecord {
    day: string;
    dayStart: string;
    status: string;
    final: boolean;
    fetchedAt: string | null;
}

export interface DayFillResponse {
    version: number;
    timeZone: string;
    status: 'complete' | 'partial' | 'busy';
    historyStart?: string;
    /** Site-local `YYYY-MM-DD` days rewritten by this request. */
    changedDays?: string[];
    /** Current stored-history revision for the requested billing period, when supplied. */
    historyRevision?: string;
    days: DayFillRecord[];
}

export interface SyncStepResult {
    complete: boolean;
    partial: boolean;
    busy: boolean;
    rateLimited: boolean;
    retryAfterMs?: number;
    stopAll: boolean;
    error: boolean;
    historyStart?: string;
    historyRevision?: string;
    /** Site-local `YYYY-MM-DD` days whose stored record changed during this request. */
    changedDays: string[];
}

export interface DataSyncDeps {
    siteId: string;
    /** Site IANA timezone used to compute site-local `YYYY-MM-DD` dates. */
    siteTimezone?: string;
    fetch: typeof fetch;
    signal: AbortSignal;
    onStatus: (status: SyncStatus, message?: string) => void;
    /** A request finished (or failed); the indicator can hide. */
    onIdle: () => void;
    /** Stored history changed: refresh what shows it. Called once per request that changed something. */
    onHistoryChanged: (changedDays: string[]) => void;
    sleep?: (ms: number) => Promise<void>;
    now?: () => Date;
    /** Billing period rendered by the page, for detecting concurrent imports from other tabs/clients. */
    period?: { start: Date; end: Date };
    /** Mutable ref holding the rendered period's stored-history revision. */
    knownRevision?: { current: string | null };
    /** Per-day signature map (`YYYY-MM-DD` -> `status:fetchedAt` or `'missing'`) carried across steps. */
    knownDays?: Map<string, string>;
}

export interface DaySlice {
    /** Site-local `YYYY-MM-DD` start date (inclusive). */
    from: string;
    /** Number of complete site-local days in `[from, from + days)`, 1..92. */
    days: number;
}

/** Server cap for `POST /api/site/[id]/days`. */
export const MAX_FILL_DAYS = 92;
/** Retry limits shared by chunks: 92 days / 3 windows per fill = 31 requests, plus retry headroom. */
export const MAX_SYNC_ATTEMPTS = 40;
const MAX_CONSECUTIVE_IDLE = 2;
const MAX_CONSECUTIVE_BUSY = 3;
/** Maximum `Retry-After` wait we'll sleep through in a background tab. */
const MAX_RETRY_AFTER_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function parseYmdUtc(ymd: string): number {
    const [y, m, d] = ymd.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
}

/** Format a `Date` as `YYYY-MM-DD` in `timeZone` (or browser local if omitted). */
export function formatYmdInTimeZone(date: Date, timeZone?: string): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(date);
}

export function addDaysYmd(ymd: string, delta: number): string {
    return new Date(parseYmdUtc(ymd) + delta * DAY_MS).toISOString().slice(0, 10);
}

export function diffDaysYmd(fromYmd: string, untilYmd: string): number {
    return Math.round((parseYmdUtc(untilYmd) - parseYmdUtc(fromYmd)) / DAY_MS);
}

/** Split `[fromYmd, untilYmd)` into contiguous slices of at most `MAX_FILL_DAYS` days. */
export function chunkDayRange(fromYmd: string, untilYmd: string, maxDays = MAX_FILL_DAYS): DaySlice[] {
    const slices: DaySlice[] = [];
    let cursor = fromYmd;
    while (cursor < untilYmd) {
        const remaining = diffDaysYmd(cursor, untilYmd);
        const days = Math.min(remaining, maxDays);
        slices.push({ from: cursor, days });
        cursor = addDaysYmd(cursor, days);
    }
    return slices;
}

/**
 * Build the ordered list of `<= 92`-day slices covering past complete days in
 * `[start, min(end, today))`, prioritizing `viewDate ± 3` days first.
 */
export function planSyncSlices(
    range: { start: Date; end: Date; viewDate?: Date },
    now: Date,
    siteTimezone?: string,
): DaySlice[] {
    const today = formatYmdInTimeZone(now, siteTimezone);
    const startDay = formatYmdInTimeZone(range.start, siteTimezone);
    const rawEndDay = formatYmdInTimeZone(range.end, siteTimezone);
    // Only past complete days: POST /api/site/[id]/days requires `from + days <= today`.
    const clampedEndDay = rawEndDay < today ? rawEndDay : today;

    // Include adjacent site-local days [viewDay - 1, viewDay + 1] (clamped < today)
    // so browser-local History at a billing-cycle boundary has every overlapping site day.
    let effectiveStart = startDay;
    let effectiveUntil = clampedEndDay;
    if (range.viewDate) {
        const viewDay = formatYmdInTimeZone(range.viewDate, siteTimezone);
        const viewMin = addDaysYmd(viewDay, -1);
        const viewMaxUntil = addDaysYmd(viewDay, 2); // inclusive viewDay + 1 -> exclusive +2
        const clampedViewUntil = viewMaxUntil < today ? viewMaxUntil : today;
        if (viewMin < clampedViewUntil) {
            if (effectiveStart >= effectiveUntil) {
                effectiveStart = viewMin;
                effectiveUntil = clampedViewUntil;
            } else {
                if (viewMin < effectiveStart) effectiveStart = viewMin;
                if (clampedViewUntil > effectiveUntil) effectiveUntil = clampedViewUntil;
            }
        }
    }

    if (effectiveStart >= effectiveUntil) return [];

    const viewDay = formatYmdInTimeZone(range.viewDate ?? now, siteTimezone);
    const rawHotStart = addDaysYmd(viewDay, -3);
    const rawHotUntil = addDaysYmd(viewDay, 4); // inclusive viewDay + 3 -> exclusive +4

    const hotStart = rawHotStart > effectiveStart ? rawHotStart : effectiveStart;
    const hotUntil = rawHotUntil < effectiveUntil ? rawHotUntil : effectiveUntil;

    if (hotStart < hotUntil) {
        return [
            ...chunkDayRange(hotStart, hotUntil),
            ...chunkDayRange(effectiveStart, hotStart),
            ...chunkDayRange(hotUntil, effectiveUntil),
        ];
    }

    return chunkDayRange(effectiveStart, effectiveUntil);
}

function parseRetryAfterMs(res: Response, body: { retryAt?: unknown } | null, nowMs: number): number | undefined {
    const header = res.headers.get('retry-after');
    if (header !== null) {
        const seconds = Number(header);
        if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
        const asDate = Date.parse(header);
        if (Number.isFinite(asDate)) return Math.max(0, asDate - nowMs);
    }
    if (typeof body?.retryAt === 'string') {
        const asDate = Date.parse(body.retryAt);
        if (Number.isFinite(asDate)) return Math.max(0, asDate - nowMs);
    }
    return undefined;
}

function detectChangedDays(
    slice: DaySlice,
    days: DayFillRecord[],
    knownDays: Map<string, string>,
    serverChangedDays?: string[],
): string[] {
    const byDay = new Map(days.map(d => [d.day, d]));
    const changed = new Set<string>(
        Array.isArray(serverChangedDays)
            ? serverChangedDays.filter((d): d is string => typeof d === 'string' && d.length > 0)
            : [],
    );

    for (let i = 0; i < slice.days; i++) {
        const ymd = addDaysYmd(slice.from, i);
        const rec = byDay.get(ymd);
        const nextSig = rec ? `${rec.status}:${rec.fetchedAt ?? ''}` : 'missing';
        const prevSig = knownDays.get(ymd);

        if (prevSig !== undefined && prevSig !== nextSig) {
            changed.add(rec?.day ?? ymd);
        }
        knownDays.set(ymd, nextSig);
    }

    return Array.from(changed);
}

/** One `POST /api/site/[id]/days` request for a single `<= 92`-day slice. */
export async function runSyncStep(deps: DataSyncDeps, slice: DaySlice): Promise<SyncStepResult> {
    const { siteId, signal, onStatus } = deps;
    const knownDays = deps.knownDays ?? new Map<string, string>();
    const result: SyncStepResult = {
        complete: false,
        partial: false,
        busy: false,
        rateLimited: false,
        stopAll: false,
        error: false,
        changedDays: [],
    };
    const nowFn = deps.now ?? (() => new Date());
    onStatus('checking');

    try {
        const requestBody: Record<string, unknown> = { from: slice.from, days: slice.days };
        if (deps.period) {
            requestBody.periodStart = deps.period.start.toISOString();
            requestBody.periodEnd = deps.period.end.toISOString();
        }
        const res = await deps.fetch(`/api/site/${encodeURIComponent(siteId)}/days`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
            signal,
        });

        let payload: unknown = null;
        try {
            payload = await res.json();
        } catch {
            payload = null;
        }

        if (res.status === 409) {
            const code = (payload as { code?: unknown } | null)?.code;
            if (code === 'TESLA_CONNECTION_REQUIRED') {
                return { ...result, stopAll: true };
            }
            return { ...result, error: true };
        }

        if (res.status === 529) {
            const throttlePayload = payload as { retryAt?: unknown; changedDays?: unknown; historyRevision?: unknown } | null;
            const retryAfterMs = parseRetryAfterMs(res, throttlePayload, nowFn().getTime());
            const changedDays = Array.isArray(throttlePayload?.changedDays)
                ? throttlePayload.changedDays.filter((d): d is string => typeof d === 'string' && d.length > 0)
                : [];
            const historyRevision = typeof throttlePayload?.historyRevision === 'string'
                ? throttlePayload.historyRevision
                : undefined;
            return { ...result, rateLimited: true, retryAfterMs, changedDays, historyRevision };
        }

        if (!res.ok || !payload || typeof payload !== 'object') {
            return { ...result, error: true };
        }

        const data = payload as Partial<DayFillResponse>;
        const days = Array.isArray(data.days) ? data.days : [];
        result.changedDays = detectChangedDays(slice, days, knownDays, data.changedDays);
        if (typeof data.historyStart === 'string') result.historyStart = data.historyStart;
        if (typeof data.historyRevision === 'string') result.historyRevision = data.historyRevision;

        if (data.status === 'complete') {
            result.complete = true;
        } else if (data.status === 'partial') {
            result.partial = true;
            onStatus('active', 'Importing historical data...');
        } else if (data.status === 'busy') {
            result.busy = true;
            onStatus('active', 'Waiting for another sync...');
        } else {
            result.error = true;
        }
    } catch (err) {
        if ((err as Error).name !== 'AbortError') console.error('Data sync error:', err);
        result.error = true;
    }

    return result;
}

/** Run one fill request, hide the indicator, and notify if stored history changed. */
export async function syncAndNotify(deps: DataSyncDeps, slice: DaySlice): Promise<SyncStepResult> {
    const result = await runSyncStep(deps, slice);
    if (!deps.signal.aborted) {
        deps.onIdle();
        let revisionMoved = false;
        if (result.historyRevision && deps.knownRevision) {
            if (deps.knownRevision.current !== null && result.historyRevision !== deps.knownRevision.current) {
                revisionMoved = true;
            }
            deps.knownRevision.current = result.historyRevision;
        }
        if (result.changedDays.length > 0 || revisionMoved) {
            deps.onHistoryChanged(result.changedDays);
        }
    }
    return result;
}

/**
 * Repeat a single `<= 92`-day slice until `complete`, respecting retry/backoff
 * limits, `529 Retry-After`, and `409 TESLA_CONNECTION_REQUIRED`.
 */
async function syncSliceUntilDone(
    deps: DataSyncDeps,
    slice: DaySlice,
): Promise<{ complete: boolean; stopAll: boolean; historyStart?: string }> {
    const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    let attempts = 0;
    let consecutiveIdle = 0;
    let consecutiveBusy = 0;
    let historyStart: string | undefined;

    while (attempts < MAX_SYNC_ATTEMPTS && !deps.signal.aborted) {
        const res = await syncAndNotify(deps, slice);
        if (res.historyStart) historyStart = res.historyStart;
        if (res.complete) return { complete: true, stopAll: false, historyStart };
        if (res.stopAll) return { complete: false, stopAll: true, historyStart };

        if (res.rateLimited) {
            const waitMs = res.retryAfterMs ?? 5_000;
            if (waitMs > MAX_RETRY_AFTER_MS) {
                return { complete: false, stopAll: true, historyStart };
            }
            deps.onStatus('active', 'Rate limited by Tesla, retrying shortly...');
            await sleep(waitMs);
            attempts++;
            continue;
        }

        if (res.busy) {
            consecutiveBusy++;
            if (consecutiveBusy >= MAX_CONSECUTIVE_BUSY) {
                return { complete: false, stopAll: false, historyStart };
            }
            await sleep(1000 * consecutiveBusy);
            attempts++;
            continue;
        }
        consecutiveBusy = 0;

        if (!res.partial) {
            return { complete: false, stopAll: false, historyStart };
        }

        if (res.changedDays.length === 0) {
            consecutiveIdle++;
            if (consecutiveIdle >= MAX_CONSECUTIVE_IDLE) {
                return { complete: false, stopAll: false, historyStart };
            }
            await sleep(1000);
        } else {
            consecutiveIdle = 0;
            await sleep(500);
        }
        attempts++;
    }

    return { complete: false, stopAll: false, historyStart };
}

/** The nearby days (viewed date ± 3 days) synced first so the chart fills in early. */
export function hotZone(viewDate: Date | undefined, now: Date): { start: Date; end: Date; center: Date } {
    const center = new Date(viewDate ?? now);
    // Midnight, so "now" moving by milliseconds does not change the range.
    center.setHours(0, 0, 0, 0);
    const start = new Date(center);
    start.setDate(start.getDate() - 3);
    const end = new Date(center);
    end.setDate(end.getDate() + 3);
    return { start, end, center };
}

/**
 * Sync past complete days in `[start, min(end, yesterday)]` in `<= 92`-day
 * chunks, prioritizing the hot zone around `viewDate` first.
 * Returns whether all slices completed (or there were no past days to sync).
 */
export async function runDataSync(
    deps: DataSyncDeps,
    range: { start: Date; end: Date; viewDate?: Date },
): Promise<boolean> {
    const now = deps.now?.() ?? new Date();
    const slices = planSyncSlices(range, now, deps.siteTimezone);
    if (slices.length === 0) return true;

    const sessionDeps: DataSyncDeps = {
        ...deps,
        knownDays: deps.knownDays ?? new Map<string, string>(),
    };

    let allComplete = true;
    let knownHistoryStart: string | undefined;

    for (const slice of slices) {
        if (sessionDeps.signal.aborted) return false;
        if (knownHistoryStart && addDaysYmd(slice.from, slice.days) <= knownHistoryStart) {
            continue;
        }
        const outcome = await syncSliceUntilDone(sessionDeps, slice);
        if (outcome.historyStart) knownHistoryStart = outcome.historyStart;
        if (outcome.stopAll) return false;
        if (!outcome.complete) allComplete = false;
    }

    return allComplete && !sessionDeps.signal.aborted;
}

/** `X-PWUsage-History-Refresh` / body `status` of `POST /api/site/[id]/days/today/refresh`. */
export type TodayHistoryStatus = 'changed' | 'current' | 'awaiting-data' | 'overdue' | 'pending' | 'throttled' | 'failed';

/** `200` body of `POST /api/site/[id]/days/today/refresh`. */
export interface TodayRefreshResponse {
    version: number;
    timeZone: string;
    status: TodayHistoryStatus;
    /** True when `knownEtag` still matched: `day` is null and the caller keeps its copy. */
    unchanged: boolean;
    day: DayRecordJson | null;
    /** Revision of today's stored record; null when it could not be read consistently. */
    etag: string | null;
}

export type TodayRefreshOutcome =
    | { kind: 'ok'; response: TodayRefreshResponse }
    | { kind: 'connection-required' }
    | { kind: 'error'; status?: number };

export interface TodayRefreshRequest {
    force?: boolean;
    checkOnly?: boolean;
    knownEtag?: string | null;
}

/**
 * One `POST /api/site/[id]/days/today/refresh`. The server resolves today in
 * the site's time zone and takes the import lease; passing `knownEtag` lets an
 * unchanged poll skip reading and returning the day payload.
 */
export async function requestTodayRefresh(
    fetchFn: typeof fetch,
    siteId: string,
    request: TodayRefreshRequest,
    signal?: AbortSignal,
): Promise<TodayRefreshOutcome> {
    const body: Record<string, unknown> = {};
    if (request.force) body.force = true;
    if (request.checkOnly) body.checkOnly = true;
    if (request.knownEtag) body.knownEtag = request.knownEtag;
    try {
        const res = await fetchFn(`/api/site/${encodeURIComponent(siteId)}/days/today/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
        });
        let payload: unknown = null;
        try {
            payload = await res.json();
        } catch {
            payload = null;
        }
        if (res.status === 409 && (payload as { code?: unknown } | null)?.code === 'TESLA_CONNECTION_REQUIRED') {
            return { kind: 'connection-required' };
        }
        if (!res.ok || !payload || typeof payload !== 'object') return { kind: 'error', status: res.status };
        const data = payload as Partial<TodayRefreshResponse>;
        if (typeof data.unchanged !== 'boolean') return { kind: 'error', status: res.status };
        return {
            kind: 'ok',
            response: {
                version: typeof data.version === 'number' ? data.version : 1,
                timeZone: typeof data.timeZone === 'string' ? data.timeZone : 'UTC',
                status: (typeof data.status === 'string' ? data.status : 'current') as TodayHistoryStatus,
                unchanged: data.unchanged,
                day: data.day && typeof data.day === 'object' ? data.day : null,
                etag: typeof data.etag === 'string' ? data.etag : null,
            },
        };
    } catch (err) {
        if ((err as Error).name !== 'AbortError') console.error('Today refresh error:', err);
        return { kind: 'error' };
    }
}

/**
 * Today's refresh for DataSyncer: runs `refreshToday` (normally the shared
 * SiteStore's `POST /days/today/refresh`) and emits `onHistoryChanged` when
 * today's stored record changed since this caller last looked: the server
 * imported new samples (`changed`), or the record's etag moved (another tab,
 * the header poll or a phone imported meanwhile). `409` changes nothing.
 */
export async function refreshTodayViaDayRefresh(
    deps: Pick<DataSyncDeps, 'siteTimezone' | 'signal' | 'onHistoryChanged' | 'now'>,
    refreshToday: () => Promise<TodayRefreshOutcome>,
    /** `missedLook`: an earlier look failed before any baseline was known. */
    lastSeenEtag: { current: string | null; missedLook?: boolean },
    /** The etag the page rendered with: the first look's baseline, so a change another caller fetched first still counts. */
    renderedEtag: () => string | null = () => null,
): Promise<boolean> {
    const outcome = await refreshToday();
    if (deps.signal.aborted) return false;
    if (outcome.kind !== 'ok') {
        if (lastSeenEtag.current === null) lastSeenEtag.missedLook = true;
        return false;
    }
    lastSeenEtag.current ??= renderedEtag();
    const { status, etag } = outcome.response;
    // With no baseline at all after a failed look, another caller may have
    // imported in between: refresh rather than assume the page is current.
    const unknownSinceMiss = lastSeenEtag.current === null && lastSeenEtag.missedLook === true;
    lastSeenEtag.missedLook = false;
    const etagMoved = unknownSinceMiss
        || (etag !== null && lastSeenEtag.current !== null && etag !== lastSeenEtag.current);
    if (etag !== null) lastSeenEtag.current = etag;
    if (status === 'changed' || etagMoved) {
        const today = formatYmdInTimeZone(deps.now?.() ?? new Date(), deps.siteTimezone);
        deps.onHistoryChanged([today]);
        return true;
    }
    return false;
}

/** Window event History listens for, since it fetches its chart on the client. */
export const HISTORY_CHANGED_EVENT = 'pwusage:history-changed';

export interface HistoryChangedDetail {
    siteId: string;
    changedDays: string[];
}

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether any changed day (an ISO site-local midnight or `YYYY-MM-DD`) can
 * affect the chart for `date` (`YYYY-MM-DD`). Allows a day either side, since
 * the chart may be drawn in the browser's time zone rather than the site's.
 */
export function changedDaysTouchDate(changedDays: string[], date: string): boolean {
    const noon = Date.parse(`${date}T12:00:00Z`);
    if (!Number.isFinite(noon)) return changedDays.length > 0;
    return changedDays.some(day => {
        const t = YMD_PATTERN.test(day) ? Date.parse(`${day}T12:00:00Z`) : Date.parse(day);
        return Number.isFinite(t) && Math.abs(t - noon) <= 2 * DAY_MS;
    });
}
