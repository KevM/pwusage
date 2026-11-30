import { NextResponse } from 'next/server';
import { Temporal } from '@js-temporal/polyfill';
import { verifySiteAccess } from '@/lib/auth-checks';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { dayRecordJson, withMissingDays } from '@/lib/day-records';
import { pool } from '@/lib/db';
import { CompactHistoryStore } from '@/lib/prototypes/compact-history-store';
import { withRequestContext } from '@/lib/request-context';
import { readEnergyDaysWithSettledCache } from '@/lib/settled-solar-archive-cache';
import { SiteRepo } from '@/lib/site-repo';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PRIVATE_NO_STORE = 'private, no-store, max-age=0';
/**
 * Days per response. Without `changedSince` a page is a calendar window of this many days. With it a page is
 * this many stored rows: the read asks for one more, which reveals whether a next page exists.
 */
const PAGE_DAYS = 92;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function json(body: unknown, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: { 'Cache-Control': PRIVATE_NO_STORE } });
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

/**
 * A site's day records for the phone: `from` (default today) through `to` (default today, clamped to today),
 * both inclusive site-local dates. Read-only: never calls Tesla. Each response covers at most 92 calendar
 * days from `from`; `nextFrom` continues the range while it runs past that window.
 * Without `changedSince`, dates with no stored day are returned as `missing` within the window.
 * `changedSince` keeps only days fetched strictly after it, so sync with an overlap: `fetchedAt` is when
 * the Tesla request started, not when the record committed.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return withRequestContext(async () => {
        try {
            const { id: siteId } = await params;
            if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);
            const site = await new SiteRepo().getSite(siteId);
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

            if (Temporal.PlainDate.compare(from, today) > 0) return json({ version: 1, enabled: true, timeZone, days: [], nextFrom: null });
            // The range runs through today's open day, which is archived as it fills.
            const through = to && Temporal.PlainDate.compare(to, today) < 0 ? to : today;
            const incremental = changedSince !== null;
            // Incremental sync pages by stored rows over the whole range; a full read pages by calendar window.
            const lastWindowDay = from.add({ days: PAGE_DAYS - 1 });
            const windowEnd = incremental || Temporal.PlainDate.compare(lastWindowDay, through) >= 0 ? through : lastWindowDay;

            const start = parseSiteLocalDateToMidnight(from.toString(), timeZone);
            const end = parseSiteLocalDateToMidnight(windowEnd.add({ days: 1 }).toString(), timeZone);
            const readLimit = incremental ? PAGE_DAYS + 1 : PAGE_DAYS;
            const read = await readEnergyDaysWithSettledCache({ siteId, timeZone, from: start, end, changedSince, limit: readLimit });
            const rows = read.slice(0, PAGE_DAYS);
            let nextFrom: string | null = null;
            if (incremental) {
                if (read.length > PAGE_DAYS) {
                    const lastDay = formatSiteDate(rows[rows.length - 1].dayStart, timeZone);
                    nextFrom = Temporal.PlainDate.from(lastDay).add({ days: 1 }).toString();
                }
            } else if (Temporal.PlainDate.compare(windowEnd, through) < 0) {
                nextFrom = windowEnd.add({ days: 1 }).toString();
            }
            const states = await new CompactHistoryStore(pool).getEmptyDays(siteId, start, end, new Date());
            const settledEmptyStarts = new Set(states.filter(state => state.settled).map(state => +state.dayStart));

            const days = rows.map(day => dayRecordJson(day, timeZone, settledEmptyStarts));
            const pageDays = !incremental ? withMissingDays(days, from.toString(), windowEnd.toString(), timeZone) : days;
            return json({ version: 1, enabled: true, timeZone, days: pageDays, nextFrom });
        } catch (error) {
            console.error('[site-days] request failed:', error);
            return json({ error: 'Failed to fetch solar history' }, 500);
        }
    });
}
