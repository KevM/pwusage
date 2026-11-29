import type { SiteWithTariffs } from './db-types';
import {
  HistoryOnboardingRepo,
  type SiteHistoryOnboardingRow,
  type StoredHistorySummary,
} from './history-onboarding-repo';
import { SolarLayoutRepo, type SiteSolarLayoutRow } from './solar-layout-repo';
import { buildSolarSystemPresentation, type SolarSystemPresentation } from './solar-system-presentation';

export interface SolarSystemBody {
  onboarding: SiteHistoryOnboardingRow | null;
  solarLayout: SiteSolarLayoutRow | null;
  storedHistory: StoredHistorySummary | null;
  presentation: SolarSystemPresentation;
}

export interface KnownSolarSystemParts {
  onboarding?: SiteHistoryOnboardingRow | null;
  solarLayout?: SiteSolarLayoutRow | null;
  userRetryAfter?: Date | null;
}

/**
 * Loads the solar system response body shared by every solar route. A value in
 * `known` (even null) skips that read, so a route that just wrote a row does not
 * read it back.
 */
export async function loadSolarSystemBody(
  site: Pick<SiteWithTariffs, 'id' | 'timezone' | 'user_id' | 'token_owner_id'>,
  known: KnownSolarSystemParts = {},
): Promise<SolarSystemBody> {
  const onboardingRepo = new HistoryOnboardingRepo();
  const [onboarding, solarLayout, userRetryAfter, storedHistory] = await Promise.all([
    known.onboarding !== undefined ? known.onboarding : onboardingRepo.getBySiteId(site.id),
    known.solarLayout !== undefined ? known.solarLayout : new SolarLayoutRepo().getBySiteId(site.id),
    known.userRetryAfter !== undefined
      ? known.userRetryAfter
      : onboardingRepo.getUserHistoryRetryAfter(site.token_owner_id ?? site.user_id),
    onboardingRepo.getStoredHistorySummary(site.id, site.timezone),
  ]);
  const presentation = buildSolarSystemPresentation({
    onboarding,
    solarLayout,
    storedHistory,
    userRetryAfter,
    timeZone: site.timezone,
  });
  return { onboarding, solarLayout, storedHistory, presentation };
}
