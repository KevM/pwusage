import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/lib/solar-layout-repo';
import { loadSolarSystemBody } from '@/lib/solar-system-body';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-system', async () => {
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    if (!(await verifySiteAccess(siteId))) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    const layoutRepo = new SolarLayoutRepo();
    const ackReveal = req.nextUrl.searchParams.get('ackReveal') === '1';

    let solarLayout = await layoutRepo.getBySiteId(siteId);
    if (ackReveal && solarLayout?.revealOwed) {
      await layoutRepo.acknowledgeReveal(siteId);
      solarLayout = { ...solarLayout, revealOwed: false };
    }

    return json(await loadSolarSystemBody(site, { solarLayout }), 200);
  })(req);
}
