import { Temporal } from '@js-temporal/polyfill';
import { after, NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { clearTransientMapStops, syncSiteCalendars } from '@/lib/ev-calendar/calendar-sync-service';
import { getEvCalendarForecastForSite } from '@/lib/ev-calendar/ev-calendar-forecast-service';
import { EvCalendarRepo, EvCalendarValidationError } from '@/lib/ev-calendar/ev-calendar-repo';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function isJsonContentType(req: NextRequest): boolean {
    const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/ignored-locations', async () => {
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);
        if (!isJsonContentType(req)) return json({ error: 'Content-Type must be application/json' }, 415);

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const body = (await req.json().catch(() => null)) as {
            tripId?: unknown;
            location?: unknown;
            label?: unknown;
        } | null;
        if (!body || typeof body !== 'object') return json({ error: 'Invalid request body' }, 400);

        const repo = new EvCalendarRepo();
        const label = typeof body.label === 'string' ? body.label : '';
        try {
            let ignored;
            if (typeof body.tripId === 'number' && Number.isInteger(body.tripId) && body.tripId > 0) {
                ignored = await repo.ignoreTripLocation(siteId, body.tripId, label);
                if (!ignored) return json({ error: 'Trip not found.' }, 404);
            } else if (typeof body.location === 'string') {
                ignored = await repo.addIgnoredLocation(siteId, body.location, label);
            } else {
                return json({ error: 'Provide tripId or location.' }, 400);
            }

            clearTransientMapStops(siteId);
            await syncSiteCalendars(siteId, undefined, { force: true }).catch(() => null);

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
            return json({ ignoredLocation: ignored, ignoredLocations, trips, forecast }, 201);
        } catch (error) {
            if (error instanceof EvCalendarValidationError) return json({ error: error.message }, 400);
            throw error;
        }
    })(req);
}
