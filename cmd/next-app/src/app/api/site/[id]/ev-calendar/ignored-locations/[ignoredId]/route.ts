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

export function DELETE(
    req: NextRequest,
    context: { params: Promise<{ id: string; ignoredId: string }> },
) {
    return observeRoute('/api/site/[id]/ev-calendar/ignored-locations/[ignoredId]', async () => {
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);

        const { id: siteId, ignoredId: rawId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const ignoredId = Number(rawId);
        if (!Number.isInteger(ignoredId) || ignoredId <= 0) return json({ error: 'Invalid ignored location id.' }, 400);

        const repo = new EvCalendarRepo();
        const removed = await repo.removeIgnoredLocation(siteId, ignoredId);
        if (!removed) return json({ error: 'Ignored location not found.' }, 404);

        clearTransientMapStops(siteId);
        if (await repo.hasSubscriptions(siteId)) {
            await syncSiteCalendars(siteId, undefined, { force: true }).catch(() => null);
        }

        const siteContext = await repo.getSiteContext(siteId);
        const today = siteContext
            ? Temporal.Now.instant().toZonedDateTimeISO(siteContext.timeZone).toPlainDate().toString()
            : undefined;
        const [ignoredLocations, trips, forecast] = await Promise.all([
            repo.listIgnoredLocations(siteId),
            repo.listTripForecasts(siteId, today),
            getEvCalendarForecastForSite(siteId, {
                syncIfStale: false,
                scheduleBackground: fn => {
                    try { after(fn); } catch { /* Outside request lifecycle */ }
                },
            }),
        ]);
        return json({ ignoredLocations, trips, forecast }, 200);
    })(req);
}
