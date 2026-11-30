import { createHash } from 'node:crypto';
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

type SolarSystemSite = Pick<SiteWithTariffs, 'id' | 'timezone' | 'user_id' | 'token_owner_id'>;

export interface SolarSystemRows {
  onboarding: SiteHistoryOnboardingRow | null;
  solarLayout: SiteSolarLayoutRow | null;
  userRetryAfter: Date | null;
  storedHistory: StoredHistorySummary | null;
}

/** Reads the rows behind the body in parallel. A value in `known` (even null) skips that read. */
export async function readSolarSystemRows(
  site: SolarSystemSite,
  known: KnownSolarSystemParts = {},
): Promise<SolarSystemRows> {
  const onboardingRepo = new HistoryOnboardingRepo();
  const [onboarding, solarLayout, userRetryAfter, storedHistory] = await Promise.all([
    known.onboarding !== undefined ? known.onboarding : onboardingRepo.getBySiteId(site.id),
    known.solarLayout !== undefined ? known.solarLayout : new SolarLayoutRepo().getBySiteId(site.id),
    known.userRetryAfter !== undefined
      ? known.userRetryAfter
      : onboardingRepo.getUserHistoryRetryAfter(site.token_owner_id ?? site.user_id),
    onboardingRepo.getStoredHistorySummary(site.id, site.timezone),
  ]);
  return { onboarding, solarLayout, userRetryAfter, storedHistory };
}

/** Builds the response body from rows already read (and possibly patched in memory). */
export function composeSolarSystemBody(
  site: Pick<SiteWithTariffs, 'timezone'>,
  rows: SolarSystemRows,
  now?: Date,
): SolarSystemBody {
  const { onboarding, solarLayout, userRetryAfter, storedHistory } = rows;
  const presentation = buildSolarSystemPresentation({
    onboarding,
    solarLayout,
    storedHistory,
    userRetryAfter,
    timeZone: site.timezone,
    now,
  });
  return { onboarding, solarLayout, storedHistory, presentation };
}

/**
 * Loads the solar system response body shared by every solar route. A value in
 * `known` (even null) skips that read, so a route that just wrote a row does not
 * read it back.
 */
export async function loadSolarSystemBody(
  site: SolarSystemSite,
  known: KnownSolarSystemParts = {},
): Promise<SolarSystemBody> {
  return composeSolarSystemBody(site, await readSolarSystemRows(site, known));
}

/** Weak validator for the serialized body: equal bodies yield equal tags. */
export function solarSystemEtag(body: SolarSystemBody): string {
  return `W/"${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32)}"`;
}
