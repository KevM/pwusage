import { Temporal } from '@js-temporal/polyfill';
import { after, NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { clearTransientMapStops, syncSiteCalendars } from '@/lib/ev-calendar/calendar-sync-service';
import { getEvCalendarForecastForSite } from '@/lib/ev-calendar/ev-calendar-forecast-service';
import { EvCalendarRepo } from '@/lib/ev-calendar/ev-calendar-repo';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function isJsonContentType(req: NextRequest): boolean {
    const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

export function PATCH(
    req: NextRequest,
    context: { params: Promise<{ id: string; tripId: string }> },
) {
    return observeRoute('/api/site/[id]/ev-calendar/trips/[tripId]', async () => {
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);
        if (!isJsonContentType(req)) return json({ error: 'Content-Type must be application/json' }, 415);

        const { id: siteId, tripId: rawTripId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const tripId = Number(rawTripId);
        if (!Number.isInteger(tripId) || tripId <= 0) return json({ error: 'Invalid trip id.' }, 400);

        const body = (await req.json().catch(() => null)) as {
            excluded?: unknown;
            chainOverride?: unknown;
        } | null;
        const hasExcluded = body !== null && typeof body === 'object' && body.excluded !== undefined;
        const hasChainOverride = body !== null && typeof body === 'object' && body.chainOverride !== undefined;
        if (!hasExcluded && !hasChainOverride) {
            return json({ error: 'Provide excluded or chainOverride.' }, 400);
        }
        if (hasExcluded && typeof body.excluded !== 'boolean') {
            return json({ error: 'excluded must be true or false.' }, 400);
        }
        if (hasChainOverride && body.chainOverride !== null && typeof body.chainOverride !== 'boolean') {
            return json({ error: 'chainOverride must be true, false, or null.' }, 400);
        }

        const repo = new EvCalendarRepo();
        let updated = true;
        if (hasExcluded) {
            updated = await repo.setTripExcluded(siteId, tripId, body.excluded as boolean);
        }
        if (updated && hasChainOverride) {
            updated = await repo.setTripChainOverride(siteId, tripId, body.chainOverride as boolean | null);
        }
        if (!updated) return json({ error: 'Trip not found.' }, 404);

        clearTransientMapStops(siteId);
        await syncSiteCalendars(siteId, undefined, { force: true }).catch(() => null);

        const siteContext = await repo.getSiteContext(siteId);
        const today = siteContext
            ? Temporal.Now.instant().toZonedDateTimeISO(siteContext.timeZone).toPlainDate().toString()
            : undefined;
        const [trips, forecast] = await Promise.all([
            repo.listTripForecasts(siteId, today),
            getEvCalendarForecastForSite(siteId, {
                syncIfStale: false,
                scheduleBackground: fn => {
                    try { after(fn); } catch { /* Outside request lifecycle */ }
                },
            }),
        ]);
        return json({ trips, forecast }, 200);
    })(req);
}
