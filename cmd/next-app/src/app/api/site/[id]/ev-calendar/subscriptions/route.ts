import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { clearTransientMapStops, syncSiteCalendars } from '@/lib/ev-calendar/calendar-sync-service';
import { EvCalendarRepo, EvCalendarValidationError } from '@/lib/ev-calendar/ev-calendar-repo';
import { CalendarUrlError } from '@/lib/ev-calendar/ics-fetch';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function isJsonContentType(req: NextRequest): boolean {
    const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const repo = new EvCalendarRepo();
        const [subscriptions, ignoredLocations] = await Promise.all([
            repo.listSubscriptions(siteId),
            repo.listIgnoredLocations(siteId),
        ]);
        return json({ subscriptions, ignoredLocations }, 200);
    })(req);
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions', async () => {
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);
        if (!isJsonContentType(req)) return json({ error: 'Content-Type must be application/json' }, 415);

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const body = (await req.json().catch(() => null)) as {
            url?: unknown;
            label?: unknown;
            taggedOnly?: unknown;
            maxRoundTripMiles?: unknown;
        } | null;
        if (!body || typeof body !== 'object') return json({ error: 'Invalid request body' }, 400);
        if (typeof body.url !== 'string') return json({ error: 'Enter a calendar URL.' }, 400);
        if (body.taggedOnly !== undefined && typeof body.taggedOnly !== 'boolean') {
            return json({ error: 'taggedOnly must be true or false.' }, 400);
        }

        const user = await getCurrentUser();
        const repo = new EvCalendarRepo();
        try {
            const subscription = await repo.createSubscription(siteId, {
                url: body.url,
                label: typeof body.label === 'string' ? body.label : '',
                taggedOnly: body.taggedOnly,
                maxRoundTripMiles: typeof body.maxRoundTripMiles === 'number' ? body.maxRoundTripMiles : undefined,
                createdByUserId: user?.id ?? null,
            });
            clearTransientMapStops(siteId);
            const syncResult = await syncSiteCalendars(siteId, undefined, { force: true }).catch(() => null);
            const subscriptions = await repo.listSubscriptions(siteId);
            const updated = subscriptions.find(s => s.id === subscription.id) ?? subscription;
            return json({ subscription: updated, subscriptions, syncResult }, 201);
        } catch (error) {
            if (error instanceof EvCalendarValidationError || error instanceof CalendarUrlError) {
                return json({ error: error.message }, 400);
            }
            throw error;
        }
    })(req);
}
