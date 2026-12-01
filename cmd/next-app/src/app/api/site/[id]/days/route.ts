import { NextResponse } from 'next/server';
import { Temporal } from '@js-temporal/polyfill';
import { verifySiteAccess } from '@/lib/auth-checks';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { dayRecordJson, withMissingDays } from '@/lib/day-records';
import {
    DAY_RECORDS_VARY, dayRecordsCacheControl, dayRecordsEtag, ifNoneMatchMatches, versionsMatchRows,
} from '@/lib/day-records-http-cache';
import { pool } from '@/lib/db';
import { Importer, planMissingWindows } from '@/lib/importer';
import { CompactHistoryStore } from '@/lib/prototypes/compact-history-store';
import { withRequestContext } from '@/lib/request-context';
import { readMobileHistoryRevision } from '@/lib/mobile-history-revision';
import { historyReadStatsFields, newHistoryReadStats } from '@/lib/history-read-stats';
import { observeRoute, setLogContext, setRequestMetrics } from '@/lib/observability';
import { readEnergyHistoryDays } from '@/lib/history-day-reads';
import { SiteRepo } from '@/lib/site-repo';
import { siteHistoryStart } from '@/lib/site-history-start';
import { TeslaRateLimitError } from '@/lib/tesla-client';
import { createTeslaClientForSite } from '@/lib/tesla-client-factory';
import { isTeslaConnectionRequired, TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ROUTE = '/api/site/[id]/days';
const PRIVATE_NO_STORE = 'private, no-store, max-age=0';
/**
 * Days per response. Without `changedSince` a page is a calendar window of this many days. With it a page is
 * this many stored rows: the read asks for one more, which reveals whether a next page exists.
 */
const PAGE_DAYS = 92;
/** A fill asks for at most this many complete site-local days; Tesla imports stay capped by FILL_BUDGET. */
const MAX_FILL_DAYS = 92;
const FILL_BUDGET = { maxWindows: 3, maxTimeMs: 15000 };
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** Serializes once, so the response size is known for `request.completed` without a second stringify. */
function json(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
    const text = JSON.stringify(body);
    setRequestMetrics({ responseBytes: Buffer.byteLength(text) });
    return new NextResponse(text, {
        status, headers: { 'Content-Type': 'application/json', 'Cache-Control': PRIVATE_NO_STORE, ...headers },
    });
}

/** Whole seconds until `at`, rounded up so a client never retries early. */
function retryAfterSeconds(at: number): string {
    return String(Math.max(Math.ceil((at - Date.now()) / 1000), 0));
}

/** A real calendar date written as `YYYY-MM-DD`, or null. */
function parseDay(value: string): Temporal.PlainDate | null {
    if (!DAY_PATTERN.test(value)) return null;
    try {
        const day = Temporal.PlainDate.from(value);
        return day.toString() === value ? day : null;
    } catch {
        return null;
    }
}

function parseInstant(value: string): Date | null {
    if (!INSTANT_PATTERN.test(value)) return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms);
}

/** Read a fill body: `{ from: 'YYYY-MM-DD', days: 1...92, periodStart?, periodEnd? }`, or null. */
function parseFill(body: unknown): { from: Temporal.PlainDate; days: number; period: { start: Date; end: Date } | null } | null {
    if (!body || typeof body !== 'object') return null;
    const { from, days, periodStart, periodEnd } = body as Record<string, unknown>;
    if (typeof from !== 'string') return null;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_FILL_DAYS) return null;
    const day = parseDay(from);
    if (!day) return null;
    const ps = typeof periodStart === 'string' ? parseInstant(periodStart) : null;
    const pe = typeof periodEnd === 'string' ? parseInstant(periodEnd) : null;
    const period = ps && pe && ps < pe ? { start: ps, end: pe } : null;
    return { from: day, days, period };
}

/**
 * A site's day records for the phone: `from` (default today) through `to` (default today, clamped to today),
 * both inclusive site-local dates. Read-only: never calls Tesla. Each response covers at most 92 calendar
 * days from `from`; `nextFrom` continues the range while it runs past that window.
 * Without `changedSince`, dates with no stored day are returned as `missing` within the window.
 * `changedSince` keeps only days fetched strictly after it, so sync with an overlap: `fetchedAt` is when
 * the Tesla request started, not when the record committed.
 * A calendar read (no `changedSince`) carries an ETag from row metadata and answers a matching
 * `If-None-Match` with 304 before any payload is read; all-final past ranges are browser-cacheable
 * (`day-records-http-cache.ts`). A `changedSince` sync is never cached.
 */
export function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return observeRoute(ROUTE, (req: Request) => readDays(req, params))(request);
}

async function readDays(request: Request, params: Promise<{ id: string }>): Promise<NextResponse> {
    return withRequestContext(async () => {
        try {
            const { id: siteId } = await params;
            setLogContext({ siteId });
            if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);
            const repo = new SiteRepo();
            const site = await repo.getSite(siteId);
            if (!site) return json({ error: 'Site not found' }, 404);
            const timeZone = site.timezone;

            const search = new URL(request.url).searchParams;
            const today = Temporal.PlainDate.from(formatSiteDate(new Date(), timeZone));
            const fromParam = search.get('from');
            const toParam = search.get('to');
            if (fromParam === null && toParam !== null) return json({ error: 'to needs from' }, 400);
            const from = fromParam === null ? today : parseDay(fromParam);
            if (!from) return json({ error: 'Invalid from' }, 400);
            const to = toParam === null ? null : parseDay(toParam);
            if (toParam !== null && !to) return json({ error: 'Invalid to' }, 400);
            if (to && Temporal.PlainDate.compare(to, from) < 0) return json({ error: 'to is before from' }, 400);
            const changedSinceParam = search.get('changedSince');
            const changedSince = changedSinceParam === null ? null : parseInstant(changedSinceParam);
            if (changedSinceParam !== null && !changedSince) return json({ error: 'Invalid changedSince' }, 400);

            // Days before it are never fetched, so a `missing` day there has no Tesla history.
            const historyStart = siteHistoryStart(site.installed, await repo.getHistoryBackfillFrom(siteId), timeZone).toString();
            if (Temporal.PlainDate.compare(from, today) > 0) return json({ version: 1, timeZone, historyStart, days: [], nextFrom: null });
            // The range runs through today's open day, which is archived as it fills.
            const through = to && Temporal.PlainDate.compare(to, today) < 0 ? to : today;
            const incremental = changedSince !== null;
            // Incremental sync pages by stored rows over the whole range; a full read pages by calendar window.
            const lastWindowDay = from.add({ days: PAGE_DAYS - 1 });
            const windowEnd = incremental || Temporal.PlainDate.compare(lastWindowDay, through) >= 0 ? through : lastWindowDay;

            const start = parseSiteLocalDateToMidnight(from.toString(), timeZone);
            const end = parseSiteLocalDateToMidnight(windowEnd.add({ days: 1 }).toString(), timeZone);
            if (incremental) return await readChangedDays({ siteId, timeZone, start, end, changedSince });

            const nextFrom = Temporal.PlainDate.compare(windowEnd, through) < 0 ? windowEnd.add({ days: 1 }).toString() : null;
            // Row metadata only: enough for the ETag, so a matching revalidation never reads a payload.
            const versions = await new CompactHistoryStore(pool).getDayVersions(siteId, start, end, new Date());
            const etag = dayRecordsEtag({ siteId, timeZone, from: from.toString(), through: windowEnd.toString(), nextFrom, historyStart, versions });
            const cacheHeaders = {
                'Cache-Control': dayRecordsCacheControl({ from: from.toString(), through: windowEnd.toString(), today: today.toString(), versions }),
                ETag: etag,
                Vary: DAY_RECORDS_VARY,
            };
            if (ifNoneMatchMatches(request.headers.get('If-None-Match'), etag)) {
                setRequestMetrics({ notModified: true, storedDays: versions.length, responseBytes: 0 });
                return new NextResponse(null, { status: 304, headers: cacheHeaders });
            }

            const stats = newHistoryReadStats();
            const rows = await readEnergyHistoryDays({ siteId, timeZone, from: start, end, changedSince: null, limit: PAGE_DAYS, stats });
            setRequestMetrics(historyReadStatsFields(stats));
            const settledEmptyStarts = new Set(versions.filter(v => v.settledEmpty).map(v => +v.dayStart));
            const days = withMissingDays(rows.map(day => dayRecordJson(day, timeZone, settledEmptyStarts)), from.toString(), windowEnd.toString(), timeZone);
            setRequestMetrics({ days: days.length, storedDays: rows.length });
            // A day rewritten between the two reads: serve this body, but never under an ETag it does not match.
            const consistent = versionsMatchRows(versions, rows);
            return json({ version: 1, timeZone, historyStart, days, nextFrom }, 200, consistent ? cacheHeaders : {});
        } catch (error) {
            console.error('[site-days] request failed:', error);
            return json({ error: 'Failed to fetch day records' }, 500);
        }
    });
}

/** A `changedSince` sync page: stored rows only, paged by row count, never cached. */
async function readChangedDays(params: { siteId: string; timeZone: string; start: Date; end: Date; changedSince: Date }): Promise<NextResponse> {
    const { siteId, timeZone, start, end, changedSince } = params;
    const stats = newHistoryReadStats();
    // One more than a page reveals whether a next page exists.
    const read = await readEnergyHistoryDays({ siteId, timeZone, from: start, end, changedSince, limit: PAGE_DAYS + 1, stats });
    setRequestMetrics(historyReadStatsFields(stats));
    const rows = read.slice(0, PAGE_DAYS);
    let nextFrom: string | null = null;
    if (read.length > PAGE_DAYS) {
        const lastDay = formatSiteDate(rows[rows.length - 1].dayStart, timeZone);
        nextFrom = Temporal.PlainDate.from(lastDay).add({ days: 1 }).toString();
    }
    const states = await new CompactHistoryStore(pool).getEmptyDays(siteId, start, end, new Date());
    const settledEmptyStarts = new Set(states.filter(state => state.settled).map(state => +state.dayStart));
    const days = rows.map(day => dayRecordJson(day, timeZone, settledEmptyStarts));
    setRequestMetrics({ days: days.length, storedDays: rows.length });
    return json({ version: 1, timeZone, days, nextFrom });
}

/**
 * Fill complete site-local days `[from, from + days)` from Tesla, then return their day records.
 * Idempotent: stored and settled-empty days are skipped, so a client retries the same slice
 * until `status` is `complete` (`partial` ran out of budget, `busy` found another import running).
 * `historyStart` is the first day that can hold data (installation or the backfill boundary);
 * a slice wholly before it is complete without calling Tesla.
 * A Tesla throttle stops the fill and answers 529 with Tesla's `Retry-After`; days already
 * written stay written and are skipped on the retry.
 */
export function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return observeRoute(ROUTE, (req: Request) => fillDays(req, params))(request);
}

async function fillDays(request: Request, params: Promise<{ id: string }>): Promise<NextResponse> {
    return withRequestContext(async () => {
        const changedDaysSet = new Set<string>();
        let revisionTarget: { siteId: string; period: { start: Date; end: Date } } | null = null;
        const readPeriodRevision = async (): Promise<{ historyRevision?: string }> => {
            if (!revisionTarget) return {};
            try {
                const { revision } = await readMobileHistoryRevision(
                    revisionTarget.siteId,
                    revisionTarget.period.start,
                    revisionTarget.period.end,
                );
                return { historyRevision: revision };
            } catch (error) {
                console.warn('[site-days] history revision unavailable:', error);
                return {};
            }
        };
        try {
            const { id: siteId } = await params;
            setLogContext({ siteId });
            if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);
            let body: unknown;
            try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
            const fill = parseFill(body);
            if (!fill) return json({ error: 'Invalid request' }, 400);
            const { from, days, period } = fill;
            if (period) revisionTarget = { siteId, period };
            const repo = new SiteRepo();
            const site = await repo.getSite(siteId);
            if (!site) return json({ error: 'Site not found' }, 404);
            const timeZone = site.timezone;

            const today = Temporal.PlainDate.from(formatSiteDate(new Date(), timeZone));
            const until = from.add({ days });
            if (Temporal.PlainDate.compare(until, today) > 0) return json({ error: 'Range must end by today' }, 400);

            const historyStart = siteHistoryStart(site.installed, await repo.getHistoryBackfillFrom(siteId), timeZone);

            const start = parseSiteLocalDateToMidnight(from.toString(), timeZone);
            const end = parseSiteLocalDateToMidnight(until.toString(), timeZone);
            let status: 'complete' | 'partial' | 'busy' = 'complete';
            if (Temporal.PlainDate.compare(until, historyStart) > 0) {
                const importFrom = Temporal.PlainDate.compare(from, historyStart) < 0
                    ? parseSiteLocalDateToMidnight(historyStart.toString(), timeZone) : start;
                const missing = await planMissingWindows(site, importFrom, end);
                if (missing.length > 0) {
                    const client = await createTeslaClientForSite(siteId, { rateLimit: 'surface' });
                    if (!client) return json({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' }, 409);
                    const result = await new Importer(client).ensureDataForRange(siteId, importFrom, end, undefined, {
                        ...FILL_BUDGET,
                        onDayChanged: dayStart => { changedDaysSet.add(formatSiteDate(dayStart, timeZone)); },
                    });
                    // A busy lock answers 0 of 0 without completing; an empty plan is 0 of 0 complete.
                    status = result.complete ? 'complete' : result.totalWindows === 0 ? 'busy' : 'partial';
                    for (const dayStart of result.changedDays ?? []) {
                        changedDaysSet.add(formatSiteDate(dayStart, timeZone));
                    }
                }
            }
            const stats = newHistoryReadStats();
            const rows = await readEnergyHistoryDays({ siteId, timeZone, from: start, end, changedSince: null, limit: days, stats });
            setRequestMetrics({ ...historyReadStatsFields(stats), days: rows.length, changedDays: changedDaysSet.size });
            const states = await new CompactHistoryStore(pool).getEmptyDays(siteId, start, end, new Date());
            const settledEmptyStarts = new Set(states.filter(state => state.settled).map(state => +state.dayStart));
            return json({
                version: 1, timeZone, status, historyStart: historyStart.toString(),
                changedDays: Array.from(changedDaysSet),
                ...await readPeriodRevision(),
                days: rows.map(day => dayRecordJson(day, timeZone, settledEmptyStarts)),
            });
        } catch (error) {
            if (error instanceof TeslaRateLimitError) {
                return json({
                    error: 'Tesla is limiting requests', code: 'TESLA_RATE_LIMITED', retryAt: error.retryAt.toISOString(),
                    retryAfterSource: error.retryAfterSource,
                    changedDays: Array.from(changedDaysSet),
                    ...await readPeriodRevision(),
                }, 529, { 'Retry-After': retryAfterSeconds(+error.retryAt) });
            }
            if (isTeslaConnectionRequired(error)) return json({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' }, 409);
            if (error instanceof TeslaRefreshBackoffError) {
                return json({ error: error.message, code: error.code }, 503, { 'Retry-After': retryAfterSeconds(error.retryAfter) });
            }
            console.error('[site-days] fill failed:', error);
            return json({ error: 'Failed to fill day records' }, 500);
        }
    });
}
