import { Temporal } from '@js-temporal/polyfill';
import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { EvCalendarRepo } from '@/lib/ev-calendar/ev-calendar-repo';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/trips', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const repo = new EvCalendarRepo();
        const siteContext = await repo.getSiteContext(siteId);
        if (!siteContext) return json({ error: 'Site not found' }, 404);

        const today = Temporal.Now.instant().toZonedDateTimeISO(siteContext.timeZone).toPlainDate().toString();
        const [trips, ignoredLocations] = await Promise.all([
            repo.listTripForecasts(siteId, today),
            repo.listIgnoredLocations(siteId),
        ]);
        return json({ trips, ignoredLocations, home: siteContext.home }, 200);
    })(req);
}
