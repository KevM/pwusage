import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { formatSiteDate } from '@/lib/date-utils';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { observeRoute, setLogContext } from '@/lib/observability';
import { validateSiteRateCountryInput } from '@/lib/rate-plan-eligibility';
import { isCrossOriginRequest } from '@/lib/request-security';
import { SiteRepo } from '@/lib/site-repo';
import {
  SolarLayoutRepo,
  SolarLayoutValidationError,
  validateCoordinates,
  validateLocationSource,
} from '@/lib/solar-layout-repo';
import { loadSolarSystemBody, solarSystemEtag, type SolarSystemBody } from '@/lib/solar-system-body';
import { TariffTimelineRepo } from '@/lib/tariff-timeline-repo';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0', ...headers } });

const jsonBody = (body: SolarSystemBody) => json(body, 200, { ETag: solarSystemEtag(body) });

export function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/location', async () => {
    if (isCrossOriginRequest(req)) {
      return json({ error: 'Cross-origin requests are not allowed' }, 403);
    }
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    const user = await getCurrentUser();
    if (!user || !(await verifySiteAccess(siteId))) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const contentType = req.headers.get('content-type')?.toLowerCase() ?? '';
    if (!contentType.includes('application/json')) {
      return json({ error: 'Content-Type must be application/json' }, 415);
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: 'Invalid request body.' }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ error: 'Invalid location payload.' }, 400);
    }

    const payload = body as Record<string, unknown>;
    try {
      const coords = validateCoordinates(payload.latitude, payload.longitude);
      const source = validateLocationSource(payload.source ?? 'searched');

      const site = await new SiteRepo().getSite(siteId);
      if (!site) {
        return json({ error: 'Site not found' }, 404);
      }

      const layoutRepo = new SolarLayoutRepo();
      const onboardingRepo = new HistoryOnboardingRepo();
      const solarLayout = await layoutRepo.setLocation(siteId, { ...coords, source });
      // A coordinate change clears the detected layout, so detection must run again.
      await onboardingRepo.reactivateForLocationChange(siteId, { layoutCleared: solarLayout.result === null });

      if (typeof payload.countryCode === 'string' && payload.countryCode.trim()) {
        const validatedCountry = validateSiteRateCountryInput({
          countryCode: payload.countryCode.trim().toUpperCase(),
          source: 'solar_location',
        });
        await new TariffTimelineRepo().setSiteRateCountry(siteId, user.id, validatedCountry);
      }

      let onboarding = await onboardingRepo.getBySiteId(siteId);
      if (!onboarding && typeof onboardingRepo.ensureActive === 'function') {
        onboarding = await onboardingRepo.ensureActive(siteId, formatSiteDate(new Date(), site.timezone));
      }
      const body = await loadSolarSystemBody(site, { solarLayout, onboarding });

      return jsonBody(body);
    } catch (error) {
      if (error instanceof SolarLayoutValidationError) {
        return json({ error: error.message }, 400);
      }
      return json({ error: 'Could not save site location.' }, 500);
    }
  })(req);
}

export function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/location', async () => {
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

    const solarLayout = await new SolarLayoutRepo().clearLocation(siteId);
    return jsonBody(await loadSolarSystemBody(site, { solarLayout }));
  })(req);
}
