import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { formatSiteDate } from '@/lib/date-utils';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { SiteRepo } from '@/lib/site-repo';
import {
  SolarLayoutRepo,
  SolarLayoutValidationError,
  validateSolarSetupUpload,
} from '@/lib/solar-layout-repo';
import { loadSolarSystemBody, solarSystemEtag } from '@/lib/solar-system-body';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0', ...headers } });

/**
 * One-time upload of the phone's on-device solar setup. Each group is validated
 * on its own: an invalid group is reported in `rejected` and the rest still
 * applies. It always starts server onboarding, even when nothing applies, so a
 * phone-only site onboards with the app closed.
 */
export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/import', async () => {
    if (isCrossOriginRequest(req)) {
      return json({ error: 'Cross-origin requests are not allowed' }, 403);
    }
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    if (!(await verifySiteAccess(siteId))) {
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

    try {
      const { upload, rejected } = validateSolarSetupUpload(body);

      const site = await new SiteRepo().getSite(siteId);
      if (!site) {
        return json({ error: 'Site not found' }, 404);
      }

      const hasGroups =
        upload.location !== undefined || upload.manualLayout !== undefined || upload.result !== undefined;
      const imported = hasGroups ? await new SolarLayoutRepo().importSetup(siteId, upload) : undefined;
      const applied = imported?.applied ?? { location: false, manualLayout: false, result: false };

      const onboardingRepo = new HistoryOnboardingRepo();
      if (applied.location) {
        await onboardingRepo.reactivateForLocationChange(siteId, { layoutCleared: false });
      }
      let onboarding;
      if (site.timezone) {
        onboarding = await onboardingRepo.ensureActive(siteId, formatSiteDate(new Date(), site.timezone));
      } else {
        console.warn(`Solar setup import for site ${siteId}: no timezone, onboarding not activated`);
      }

      const systemBody = await loadSolarSystemBody(site, {
        ...(imported ? { solarLayout: imported.row } : {}),
        onboarding,
      });
      return json({ ...systemBody, applied, rejected }, 200, { ETag: solarSystemEtag(systemBody) });
    } catch (error) {
      if (error instanceof SolarLayoutValidationError) {
        return json({ error: error.message }, 400);
      }
      return json({ error: 'Could not import solar setup.' }, 500);
    }
  })(req);
}
