import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { formatSiteDate } from '@/lib/date-utils';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/lib/solar-layout-repo';
import { buildSolarSystemPresentation } from '@/lib/solar-system-presentation';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/onboarding/restart', async () => {
    if (isCrossOriginRequest(req)) {
      return json({ error: 'Cross-origin requests are not allowed' }, 403);
    }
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
    const siteToday = formatSiteDate(new Date(), site.timezone);
    const [onboarding, solarLayout, userRetryAfter, storedHistory] = await Promise.all([
      onboardingRepo.restart(siteId, siteToday),
      layoutRepo.getBySiteId(siteId),
      onboardingRepo.getUserHistoryRetryAfter(site.token_owner_id ?? site.user_id),
      typeof onboardingRepo.getStoredHistorySummary === 'function'
        ? onboardingRepo.getStoredHistorySummary(siteId, site.timezone)
        : Promise.resolve(null),
    ]);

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
