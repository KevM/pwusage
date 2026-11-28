import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { SiteRepo } from '@/lib/site-repo';
import {
  SolarLayoutRepo,
  SolarLayoutValidationError,
  validateManualSolarLayout,
} from '@/lib/solar-layout-repo';
import { buildSolarSystemPresentation } from '@/lib/solar-system-presentation';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/manual', async () => {
    if (isCrossOriginRequest(req)) {
      return json({ error: 'Cross-origin requests are not allowed' }, 403);
    }
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    if (!(await verifySiteAccess(siteId))) {
      return json({ error: 'Unauthorized' }, 401);
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: 'Invalid request body.' }, 400);
    }

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    try {
      const validated = validateManualSolarLayout(body);
      const layoutRepo = new SolarLayoutRepo();
      const onboardingRepo = new HistoryOnboardingRepo();
      const [solarLayout, onboarding, userRetryAfter, storedHistory] = await Promise.all([
        layoutRepo.setManualLayout(siteId, validated),
        onboardingRepo.getBySiteId(siteId),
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
      return json({ solarLayout, onboarding, storedHistory, presentation }, 200);
    } catch (error) {
      if (error instanceof SolarLayoutValidationError) {
        return json({ error: error.message }, 400);
      }
      return json({ error: 'Could not save solar system details.' }, 500);
    }
  })(req);
}

export function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/manual', async () => {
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

    const layoutRepo = new SolarLayoutRepo();
    const onboardingRepo = new HistoryOnboardingRepo();
    const [solarLayout, onboarding, userRetryAfter, storedHistory] = await Promise.all([
      layoutRepo.setManualLayout(siteId, null),
      onboardingRepo.getBySiteId(siteId),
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
    return json({ solarLayout, onboarding, storedHistory, presentation }, 200);
  })(req);
}
