import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { runOnboardingStepForSite } from '@/lib/history-onboarding-service';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { SiteRepo } from '@/lib/site-repo';
import { buildSolarSystemPresentation } from '@/lib/solar-system-presentation';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store, max-age=0', ...headers },
  });

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/onboarding/step', async () => {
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

    const step = await runOnboardingStepForSite(siteId, { leaseSeconds: 45 });
    if (step.outcome === 'not_found') {
      return json({ error: 'Site not found' }, 404);
    }

    const onboardingRepo = new HistoryOnboardingRepo();
    const [userRetryAfter, storedHistory] = await Promise.all([
      onboardingRepo.getUserHistoryRetryAfter(site.token_owner_id ?? site.user_id),
      typeof onboardingRepo.getStoredHistorySummary === 'function'
        ? onboardingRepo.getStoredHistorySummary(siteId, site.timezone)
        : Promise.resolve(null),
    ]);
    const presentation = buildSolarSystemPresentation({
      onboarding: step.onboarding,
      solarLayout: step.layout,
      storedHistory,
      userRetryAfter: step.outcome === 'rate_limited' ? step.retryAt : userRetryAfter,
      timeZone: site.timezone,
    });

    if (step.outcome === 'rate_limited') {
      return json(
        {
          outcome: step.outcome,
          retryAfterSeconds: step.retryAfterSeconds,
          onboarding: step.onboarding,
          solarLayout: step.layout,
          presentation,
        },
        529,
        { 'Retry-After': String(step.retryAfterSeconds) },
      );
    }

    return json(
      {
        outcome: step.outcome,
        onboarding: step.onboarding,
        solarLayout: step.layout,
        presentation,
      },
      200,
    );
  })(req);
}
