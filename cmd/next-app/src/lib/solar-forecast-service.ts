import { createHash, randomUUID } from 'node:crypto';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight } from './date-utils';
import type { Site } from './db-types';
import { logEvent, errorFields } from './observability';
import { OpenMeteoClient, OpenMeteoClientError } from './open-meteo-client';
import { SiteRepo } from './site-repo';
import { aggregateSolarActuals, SOLAR_ACTUALS_DAYS } from './solar-actuals';
import {
  integrateIntervalsToUtcHours,
  SolarForecastRepo,
  type SolarForecastCacheRow,
} from './solar-forecast-repo';
import {
  computeOpenMeteoForecastWasm,
  correctSolarForecastWasm,
  type SolarActualsHourDTO,
  type SolarForecastIntervalDTO,
  type SolarHomeLocationDTO,
} from './solar-forecast-wasm';
import { roundCoord, SolarLayoutRepo, type SiteSolarLayoutRow } from './solar-layout-repo';
import type { SolarLayoutDTO } from './solar-layout-wasm';
import { resolveEffectiveSolarLayout } from './solar-system-presentation';

export const OPEN_METEO_MODEL_VERSION = 'open-meteo-haydavies-1';
export const REFRESH_THRESHOLD_MS = 3 * 3600 * 1000;
export const MAXIMUM_USABLE_AGE_MS = 6 * 3600 * 1000;
export const OPEN_METEO_ATTRIBUTION = {
  label: 'Forecast by Open-Meteo.',
  url: 'https://open-meteo.com/',
} as const;

const DEFAULT_MAX_PER_HOUR = 60;

export interface SolarForecastConfiguration {
  location: SolarHomeLocationDTO;
  layout: SolarLayoutDTO;
  fingerprint: string;
  cacheRevision: string;
}

export type SolarForecastResult =
  | {
      status: 'ready';
      intervals: SolarForecastIntervalDTO[];
      fetchedAtSec: number;
      attribution: { label: string; url: string };
    }
  | {
      status: 'none';
    };

export interface GetSolarForecastOptions {
  now?: Date;
  allowBlockingRefresh?: boolean;
  scheduleBackground?: (fn: () => Promise<void>) => void;
  deps?: SolarForecastServiceDeps;
}

export interface SolarForecastServiceDeps {
  layoutRepo?: Pick<SolarLayoutRepo, 'getBySiteId'>;
  forecastRepo?: SolarForecastRepo;
  openMeteoClient?: OpenMeteoClient;
  siteRepo?: Pick<SiteRepo, 'getSitesByIds'>;
  readActuals?: (params: { siteId: string; timeZone: string; now: Date }) => Promise<SolarActualsHourDTO[]>;
  computeForecastWasm?: typeof computeOpenMeteoForecastWasm;
  correctForecastWasm?: typeof correctSolarForecastWasm;
  maxPerHour?: number;
}

const globalForInFlight = globalThis as unknown as {
  __solarForecastInFlight?: Map<string, Promise<SolarForecastResult>>;
};
const inFlightRefreshes = globalForInFlight.__solarForecastInFlight ?? new Map<string, Promise<SolarForecastResult>>();
globalForInFlight.__solarForecastInFlight = inFlightRefreshes;

function resolveAcClipKw(solarLayoutRecord: SiteSolarLayoutRow, isManual: boolean): number | null {
  if (isManual && solarLayoutRecord.manualLayout) {
    // The cap applies to the summed output of every plane, so it is only valid
    // when every system's inverter is known: a partial sum would clip systems
    // whose inverter was never entered.
    const values = solarLayoutRecord.manualLayout.systems.map(s => s.inverterAcKw);
    if (values.length === 0 || !values.every((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)) {
      return null;
    }
    return values.reduce((sum, v) => sum + v, 0);
  }
  const detectedClip = solarLayoutRecord.result?.acClipKw;
  return typeof detectedClip === 'number' && Number.isFinite(detectedClip) && detectedClip > 0 ? detectedClip : null;
}

export function computeForecastConfiguration(
  site: Pick<Site, 'id' | 'timezone'>,
  solarLayoutRecord: SiteSolarLayoutRow | null,
): SolarForecastConfiguration | null {
  if (!solarLayoutRecord || solarLayoutRecord.latitude === null || solarLayoutRecord.longitude === null) {
    return null;
  }

  const effective = resolveEffectiveSolarLayout(solarLayoutRecord);
  if (!effective || effective.planes.length === 0 || effective.confidence === 'low') {
    return null;
  }

  const latitude = roundCoord(solarLayoutRecord.latitude);
  const longitude = roundCoord(solarLayoutRecord.longitude);
  const acClipKw = resolveAcClipKw(solarLayoutRecord, effective.isManual);
  const detectedDate = effective.isManual ? solarLayoutRecord.manualSetAt : solarLayoutRecord.detectedAt;
  const detectedAtSec = detectedDate ? Math.floor(detectedDate.getTime() / 1000) : null;

  const layout: SolarLayoutDTO = {
    planes: effective.planes.map(plane => ({
      azimuth: plane.azimuth,
      tilt: plane.tilt,
      dcKwp: plane.dcKwp,
    })),
    acClipKw,
    confidence: effective.confidence === 'manual' ? 'high' : effective.confidence,
    detectedAt: detectedAtSec,
    isManual: effective.isManual,
  };

  const sortedPlanes = layout.planes
    .map(p => `${p.azimuth},${p.tilt},${p.dcKwp}`)
    .sort()
    .join(';');

  const fingerprintInput = [
    'open-meteo',
    OPEN_METEO_MODEL_VERSION,
    latitude.toFixed(2),
    longitude.toFixed(2),
    sortedPlanes,
    acClipKw !== null ? String(acClipKw) : 'none',
    site.timezone,
  ].join('|');

  const fingerprint = createHash('sha256').update(fingerprintInput).digest('hex').slice(0, 32);
  const cacheRevision = `${fingerprint}@${detectedAtSec !== null ? String(detectedAtSec) : 'none'}`;

  return {
    location: { latitude, longitude },
    layout,
    fingerprint,
    cacheRevision,
  };
}

function isCacheUsable(
  cached: SolarForecastCacheRow | null,
  cacheRevision: string,
  now: Date,
  endOfTomorrow: Date,
  maxAgeMs: number,
): cached is SolarForecastCacheRow {
  if (!cached || cached.cacheRevision !== cacheRevision) return false;
  const ageMs = now.getTime() - cached.fetchedAt.getTime();
  if (ageMs < 0 || ageMs > maxAgeMs) return false;
  return (
    cached.coverageStart.getTime() <= now.getTime() &&
    cached.coverageEnd.getTime() >= endOfTomorrow.getTime()
  );
}

function isCacheFresh(cached: SolarForecastCacheRow, now: Date, endOfTomorrow: Date): boolean {
  const ageMs = now.getTime() - cached.fetchedAt.getTime();
  return (
    ageMs >= 0 &&
    ageMs < REFRESH_THRESHOLD_MS &&
    cached.coverageStart.getTime() <= now.getTime() &&
    cached.coverageEnd.getTime() >= endOfTomorrow.getTime()
  );
}

async function touchDemandIfDue(
  deps: ReturnType<typeof resolveDeps>,
  siteId: string,
  lastDemand: Date | null,
  now: Date,
): Promise<void> {
  const needsDemandTouch = !lastDemand || now.getTime() - lastDemand.getTime() >= 3_600_000;
  if (!needsDemandTouch || typeof deps.forecastRepo.touchForecastDemand !== 'function') return;
  await deps.forecastRepo.touchForecastDemand(siteId, now).catch((error) => {
    logEvent('warn', 'solar-forecast.demand-touch-failed', {
      siteId,
      error: errorFields(error),
    });
  });
}

function toReadyResult(cached: SolarForecastCacheRow): SolarForecastResult {
  return {
    status: 'ready',
    intervals: cached.correctedIntervals,
    fetchedAtSec: Math.floor(cached.fetchedAt.getTime() / 1000),
    attribution: OPEN_METEO_ATTRIBUTION,
  };
}

function resolveDeps(deps?: SolarForecastServiceDeps) {
  return {
    layoutRepo: deps?.layoutRepo ?? new SolarLayoutRepo(),
    forecastRepo: deps?.forecastRepo ?? new SolarForecastRepo(),
    openMeteoClient: deps?.openMeteoClient ?? new OpenMeteoClient(),
    siteRepo: deps?.siteRepo ?? new SiteRepo(),
    readActuals:
      deps?.readActuals ??
      ((params: { siteId: string; timeZone: string; now: Date }) => aggregateSolarActuals(params)),
    computeForecastWasm: deps?.computeForecastWasm ?? computeOpenMeteoForecastWasm,
    correctForecastWasm: deps?.correctForecastWasm ?? correctSolarForecastWasm,
    maxPerHour: deps?.maxPerHour ?? (Number(process.env.OPEN_METEO_MAX_PER_HOUR) || DEFAULT_MAX_PER_HOUR),
  };
}

export async function getSolarForecastForSite(
  site: Pick<Site, 'id' | 'timezone'>,
  options: GetSolarForecastOptions = {},
): Promise<SolarForecastResult> {
  const now = options.now ?? new Date();
  const deps = resolveDeps(options.deps);
  const todayMidnight = getSiteMidnight(now, site.timezone);
  const endOfTomorrow = addDaysInSiteTimezone(todayMidnight, 2, site.timezone);

  // Fast path: one joined read. Layout writes delete the cache row
  // (SolarLayoutRepo), so a fresh row is valid for the current layout and the
  // layout itself need not be read or fingerprinted.
  const read = await deps.forecastRepo.getCacheWithDemand(site.id);
  const cached = read?.cache ?? null;
  if (read && isCacheFresh(read.cache, now, endOfTomorrow)) {
    await touchDemandIfDue(deps, site.id, read.lastForecastRequestedAt, now);
    return toReadyResult(read.cache);
  }

  // Slow path: missing, stale or partially covering cache.
  const layoutRow = await deps.layoutRepo.getBySiteId(site.id);
  const config = computeForecastConfiguration(site, layoutRow);
  if (!config) {
    return { status: 'none' };
  }
  await touchDemandIfDue(deps, site.id, layoutRow?.lastForecastRequestedAt ?? null, now);

  const isUsableStale = isCacheUsable(cached, config.cacheRevision, now, endOfTomorrow, MAXIMUM_USABLE_AGE_MS);
  if (isUsableStale) {
    if (options.scheduleBackground) {
      options.scheduleBackground(async () => {
        try {
          await refreshSolarForecastForSite(site, now, options.deps);
        } catch (error) {
          logEvent('warn', 'solar-forecast.background-refresh-failed', {
            siteId: site.id,
            error: errorFields(error),
          });
        }
      });
    }
    return toReadyResult(cached);
  }

  if (options.allowBlockingRefresh) {
    return refreshSolarForecastForSite(site, now, options.deps);
  }

  if (options.scheduleBackground) {
    options.scheduleBackground(async () => {
      try {
        await refreshSolarForecastForSite(site, now, options.deps);
      } catch (error) {
        logEvent('warn', 'solar-forecast.background-refresh-failed', {
          siteId: site.id,
          error: errorFields(error),
        });
      }
    });
  }

  return { status: 'none' };
}

export async function refreshSolarForecastForSite(
  site: Pick<Site, 'id' | 'timezone'>,
  now: Date = new Date(),
  rawDeps?: SolarForecastServiceDeps,
): Promise<SolarForecastResult> {
  const deps = resolveDeps(rawDeps);
  const layoutRow = await deps.layoutRepo.getBySiteId(site.id);
  const config = computeForecastConfiguration(site, layoutRow);
  if (!layoutRow || !config) {
    return { status: 'none' };
  }

  const flightKey = `${site.id}#${config.cacheRevision}`;
  const existingFlight = inFlightRefreshes.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const runPromise = (async (): Promise<SolarForecastResult> => {
    const owner = randomUUID();
    const leased = await deps.forecastRepo.acquireRefreshLease(site.id, owner, 30, now);
    if (!leased) {
      const todayMidnight = getSiteMidnight(now, site.timezone);
      const endOfTomorrow = addDaysInSiteTimezone(todayMidnight, 2, site.timezone);
      const cached = await deps.forecastRepo.getCache(site.id);
      if (isCacheUsable(cached, config.cacheRevision, now, endOfTomorrow, MAXIMUM_USABLE_AGE_MS)) {
        return toReadyResult(cached);
      }
      return { status: 'none' };
    }

    try {
      const reservation = await deps.forecastRepo.reserveOpenMeteoSlot(now, deps.maxPerHour);
      if (!reservation.granted) {
        logEvent('info', 'solar-forecast.ledger-refused', {
          siteId: site.id,
          reason: reservation.reason,
        });
        return { status: 'none' };
      }

      let weather;
      try {
        weather = await deps.openMeteoClient.forecast(config.location);
      } catch (error) {
        if (error instanceof OpenMeteoClientError && error.category === 'deferred') {
          await deps.forecastRepo.recordOpenMeteoDeferral(
            error.deferredUntil ?? new Date(now.getTime() + 3_600_000),
          );
        }
        logEvent('warn', 'solar-forecast.fetch-failed', {
          siteId: site.id,
          category: error instanceof OpenMeteoClientError ? error.category : 'unknown',
          error: errorFields(error),
        });
        return { status: 'none' };
      }

      const todayMidnight = getSiteMidnight(now, site.timezone);
      const windowStart = addDaysInSiteTimezone(todayMidnight, -1, site.timezone);
      const windowEnd = addDaysInSiteTimezone(todayMidnight, 3, site.timezone);
      const windowStartSec = Math.floor(windowStart.getTime() / 1000);
      const windowEndSec = Math.floor(windowEnd.getTime() / 1000);

      const rawIntervals = await deps.computeForecastWasm({
        weather,
        layout: config.layout,
        location: config.location,
        windowStartSec,
        windowEndSec,
        timeZone: site.timezone,
      });

      if (rawIntervals.length === 0) {
        return { status: 'none' };
      }

      const fetchedAtSec = Math.floor(now.getTime() / 1000);
      const rawHours = integrateIntervalsToUtcHours(rawIntervals);
      await deps.forecastRepo.upsertHistoryCohorts(
        site.id,
        config.fingerprint,
        fetchedAtSec,
        site.timezone,
        rawHours,
      );

      const fromLocalDay = formatSiteDate(
        addDaysInSiteTimezone(todayMidnight, -SOLAR_ACTUALS_DAYS, site.timezone),
        site.timezone,
      );
      const [actuals, cohorts] = await Promise.all([
        deps.readActuals({ siteId: site.id, timeZone: site.timezone, now }),
        deps.forecastRepo.readHistoryCohorts(site.id, config.fingerprint, fromLocalDay, fetchedAtSec),
      ]);

      const corrected = await deps.correctForecastWasm({
        intervals: rawIntervals,
        fetchedAtSec,
        nowSec: fetchedAtSec,
        timeZone: site.timezone,
        acClipKw: config.layout.acClipKw,
        sameDayPastForecast: cohorts.sameDayPastForecast,
        dayAheadPastForecast: cohorts.dayAheadPastForecast,
        actuals,
      });

      const coverageStartSec = rawIntervals.reduce(
        (min, item) => Math.min(min, item.periodStart),
        rawIntervals[0].periodStart,
      );
      const coverageEndSec = rawIntervals.reduce(
        (max, item) => Math.max(max, item.periodEnd),
        rawIntervals[0].periodEnd,
      );
      const maxActualHourSec = actuals.reduce<number | null>(
        (max, item) => (max === null || item.hourStartSec > max ? item.hourStartSec : max),
        null,
      );

      // Conditional on the layout row still being the one this refresh read, so
      // a layout write (which deletes the cache) is never overwritten by a
      // forecast computed from the previous layout.
      const saved = await deps.forecastRepo.upsertCache({
        siteId: site.id,
        layoutUpdatedAt: layoutRow.updatedAt,
        providerId: 'open-meteo',
        fingerprint: config.fingerprint,
        cacheRevision: config.cacheRevision,
        fetchedAt: now,
        coverageStart: new Date(coverageStartSec * 1000),
        coverageEnd: new Date(coverageEndSec * 1000),
        acClipKw: config.layout.acClipKw ?? null,
        rawIntervals,
        correctedIntervals: corrected.intervals,
        correctionSummary: {
          sameDay: corrected.sameDay,
          dayAhead: corrected.dayAhead,
        },
        correctedAt: now,
        actualsThrough: maxActualHourSec !== null ? new Date((maxActualHourSec + 3600) * 1000) : null,
      });

      if (!saved) {
        logEvent('info', 'solar-forecast.stale-refresh-discarded', { siteId: site.id });
        return { status: 'none' };
      }
      return toReadyResult(saved);
    } finally {
      await deps.forecastRepo.releaseRefreshLease(site.id, owner).catch(() => undefined);
    }
  })();

  inFlightRefreshes.set(flightKey, runPromise);
  try {
    return await runPromise;
  } finally {
    if (inFlightRefreshes.get(flightKey) === runPromise) {
      inFlightRefreshes.delete(flightKey);
    }
  }
}

export interface RefreshDueSolarForecastsSummary {
  checked: number;
  refreshed: number;
  stopped?: 'budget' | 'deferred';
  sites: Array<{ siteId: string; status: 'ready' | 'none' }>;
}

export async function refreshDueSolarForecasts(options: {
  maxTimeMs?: number;
  maxSites?: number;
  now?: Date;
  deps?: SolarForecastServiceDeps;
} = {}): Promise<RefreshDueSolarForecastsSummary> {
  const maxTimeMs = options.maxTimeMs ?? 40_000;
  const maxSites = options.maxSites ?? 10;
  const now = options.now ?? new Date();
  const deps = resolveDeps(options.deps);
  const startedMs = Date.now();

  const dueSiteIds = await deps.forecastRepo.listDueSiteIds(now, maxSites);
  const sites: Array<{ siteId: string; status: 'ready' | 'none' }> = [];
  let refreshed = 0;
  let stopped: 'budget' | 'deferred' | undefined;

  for (const siteId of dueSiteIds) {
    if (Date.now() - startedMs >= maxTimeMs) {
      stopped = 'budget';
      break;
    }

    const [site] = await deps.siteRepo.getSitesByIds([siteId]);
    if (!site) {
      sites.push({ siteId, status: 'none' });
      continue;
    }

    const res = await refreshSolarForecastForSite(site, new Date(), options.deps);
    sites.push({ siteId, status: res.status });
    if (res.status === 'ready') {
      refreshed += 1;
    } else if (await deps.forecastRepo.isOpenMeteoDeferred(new Date())) {
      stopped = 'deferred';
      break;
    }
  }

  return {
    checked: sites.length,
    refreshed,
    ...(stopped ? { stopped } : {}),
    sites,
  };
}
