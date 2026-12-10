import { after, NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { getEvCalendarForecastForSite } from '@/lib/ev-calendar/ev-calendar-forecast-service';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/forecast', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const syncIfStale = req.nextUrl.searchParams.get('sync') !== '0';
        const forecast = await getEvCalendarForecastForSite(siteId, {
            syncIfStale,
            scheduleBackground: fn => {
                try { after(fn); } catch { /* Outside request lifecycle */ }
            },
        });
        if (!forecast) return json({ error: 'Site not found' }, 404);
        return json({ forecast }, 200);
    })(req);
}
