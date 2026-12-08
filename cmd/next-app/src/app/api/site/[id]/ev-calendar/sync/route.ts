import { after, NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { getEvCalendarForecastForSite } from '@/lib/ev-calendar/ev-calendar-forecast-service';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/sync', async () => {
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const body = (await req.json().catch(() => ({}))) as { force?: unknown } | null;
        const force = Boolean(body && typeof body === 'object' && body.force === true);

        const forecast = await getEvCalendarForecastForSite(siteId, {
            syncIfStale: true,
            forceSync: force,
            scheduleBackground: fn => {
                try { after(fn); } catch { /* Outside request lifecycle */ }
            },
        });
        if (!forecast) return json({ error: 'Site not found' }, 404);
        return json({ forecast }, 200);
    })(req);
}
