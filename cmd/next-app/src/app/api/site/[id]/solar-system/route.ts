import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { observeRoute, setLogContext } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/lib/solar-layout-repo';
import { buildSolarSystemPresentation } from '@/lib/solar-system-presentation';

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

    const onboardingRepo = new HistoryOnboardingRepo();
    const layoutRepo = new SolarLayoutRepo();
    const ackReveal = req.nextUrl.searchParams.get('ackReveal') === '1';

    const [onboarding, initialLayout, userRetryAfter, storedHistory] = await Promise.all([
      onboardingRepo.getBySiteId(siteId),
      layoutRepo.getBySiteId(siteId),
      onboardingRepo.getUserHistoryRetryAfter(site.token_owner_id ?? site.user_id),
      typeof onboardingRepo.getStoredHistorySummary === 'function'
        ? onboardingRepo.getStoredHistorySummary(siteId, site.timezone)
        : Promise.resolve(null),
    ]);

    let solarLayout = initialLayout;
    if (ackReveal && solarLayout?.revealOwed) {
      await layoutRepo.acknowledgeReveal(siteId);
      solarLayout = { ...solarLayout, revealOwed: false };
    }

    const presentation = buildSolarSystemPresentation({
      onboarding,
      solarLayout,
      storedHistory,
      userRetryAfter,
      timeZone: site.timezone,
    });

    return json({ onboarding, solarLayout, storedHistory, presentation }, 200);
  })(req);
}
