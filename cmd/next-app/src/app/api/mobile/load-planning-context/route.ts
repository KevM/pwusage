import { NextResponse } from 'next/server';
import { SiteRepo } from '@/lib/site-repo';
import { verifySiteAccess } from '@/lib/auth-checks';
import { withRequestContext } from '@/lib/request-context';
import { loadHouseholdPatternForSite } from '@/lib/household-pattern-service';

export const dynamic = 'force-dynamic';

const PRIVATE_NO_STORE = 'private, no-store, max-age=0';

function json(body: unknown, status = 200): NextResponse {
    return NextResponse.json(body, {
        status,
        headers: { 'Cache-Control': PRIVATE_NO_STORE },
    });
}

export async function GET(request: Request): Promise<NextResponse> {
    return withRequestContext(async () => {
        try {
            const siteId = new URL(request.url).searchParams.get('siteId');
            if (!siteId) return json({ error: 'Missing siteId' }, 400);
            if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

            const site = await new SiteRepo().getSite(siteId);
            if (!site) return json({ error: 'Site not found' }, 404);

            const asOf = new Date();
            const { pattern } = await loadHouseholdPatternForSite(site, asOf);
            return json({
                version: 1,
                site: { id: site.id, timezone: site.timezone },
                units: { power: 'kW', localMinute: 'minute-of-day' },
                asOf: asOf.toISOString(),
                ...pattern,
            });
        } catch (error) {
            console.error('[mobile-load-planning-context] request failed:', error);
            return json({ error: 'Failed to fetch mobile load planning context' }, 500);
        }
    });
}
