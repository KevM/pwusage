import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { OpenMeteoClient, OpenMeteoClientError } from './open-meteo-client';
import type { SolarForecastCacheRow, SolarForecastRepo } from './solar-forecast-repo';
import {
  computeForecastConfiguration,
  getSolarForecastForSite,
  OPEN_METEO_ATTRIBUTION,
  refreshSolarForecastForSite,
  type SolarForecastServiceDeps,
} from './solar-forecast-service';
import type { OpenMeteoWeatherDTO } from './solar-forecast-wasm';
import type { ManualSolarLayout, SiteSolarLayoutRow } from './solar-layout-repo';

const shouldTestWasm = Boolean(process.env.CI) || existsSync('wasm/pwusage-core.wasm');
const site = { id: 'site-1', timezone: 'UTC' };

interface MatchedForecastFixture {
  siteTimeZone: string;
  now: number;
  coverageStart: number;
  coverageEnd: number;
  missingHour: number;
  location: { latitude: number; longitude: number; source: 'device' };
  manualLayout: ManualSolarLayout;
  weather: OpenMeteoWeatherDTO;
  actuals: Array<{ hourStart: number; wh: number; complete: boolean }>;
  rawPowerKw: number[];
  correctedPowerKw: number[];
}

function makeLayoutRow(overrides: Partial<SiteSolarLayoutRow> = {}): SiteSolarLayoutRow {
  return {
    siteId: 'site-1',
    latitude: 30.27,
    longitude: -97.74,
    locationSource: 'map',
    locationSetAt: new Date('2026-11-01T00:00:00Z'),
    result: {
      status: 'detected',
      confidence: 'high',
      reasons: [],
      planes: [
        {
          azimuth: 180,
          tilt: 20,
          dcKwp: 6.4,
          effectiveKw: 5.5,
          azimuthRange90: [170, 190],
          tiltRange90: [15, 25],
        },
      ],
      acClipKw: 5.0,
      historyDays: 30,
      clearDays: 20,
    },
    status: 'detected',
    detectedAt: new Date('2026-11-20T00:00:00Z'),
    attemptedAt: new Date('2026-11-20T00:00:00Z'),
    detectorVersion: 1,
    resultLatitude: 30.27,
    resultLongitude: -97.74,
    resultLocationSource: 'map',
    manualLayout: null,
    manualSetAt: null,
    revealOwed: false,
    updatedAt: new Date('2026-11-20T00:00:00Z'),
    ...overrides,
  };
}

function makeCacheRow(
  config: NonNullable<ReturnType<typeof computeForecastConfiguration>>,
  overrides: Partial<SolarForecastCacheRow> = {},
): SolarForecastCacheRow {
  return {
    siteId: 'site-1',
    providerId: 'open-meteo',
    fingerprint: config.fingerprint,
    cacheRevision: config.cacheRevision,
    fetchedAt: new Date('2026-11-28T11:00:00Z'),
    coverageStart: new Date('2026-11-28T00:00:00Z'),
    coverageEnd: new Date('2026-11-30T00:00:00Z'),
    acClipKw: 5.0,
    rawIntervals: [{ periodStart: 1795867200, periodEnd: 1795870800, powerKw: 3.2 }],
    correctedIntervals: [{ periodStart: 1795867200, periodEnd: 1795870800, powerKw: 3.0 }],
    correctionSummary: {},
    correctedAt: new Date('2026-11-28T11:00:00Z'),
    actualsThrough: null,
    refreshInFlightUntil: null,
    refreshOwner: null,
    updatedAt: new Date('2026-11-28T11:00:00Z'),
    ...overrides,
  };
}

function withDemand(cache: SolarForecastCacheRow, lastForecastRequestedAt: Date | null = null) {
  return { cache, lastForecastRequestedAt };
}

describe('solar-forecast-service', () => {
  it.runIf(shouldTestWasm).each([0, 1, 5])('matches native fall DST forecasts with %i complete history hours', async samples => {
    const fixture = JSON.parse(readFileSync(new URL(
      '../../../ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/SolarForecast/matched-open-meteo.json',
      import.meta.url,
    ), 'utf8')) as MatchedForecastFixture;
    const actuals = fixture.actuals.map(hour => ({
      hourStartSec: hour.hourStart, energyWh: hour.wh, complete: hour.complete,
    }));
    const sameDayPastForecast = actuals.map(({ hourStartSec }) => ({ hourStartSec, energyWh: 4000 }));
    const dayAheadPastForecast = actuals.map(({ hourStartSec }) => ({ hourStartSec, energyWh: 2500 }));
    const upsertCache = vi.fn<SolarForecastRepo['upsertCache']>()
      .mockImplementation(async row => ({
        ...row,
        providerId: row.providerId ?? 'open-meteo',
        refreshInFlightUntil: null,
        refreshOwner: null,
        updatedAt: row.fetchedAt,
      }));
    const fetchImpl = vi.fn().mockResolvedValue(Response.json(fixture.weather));
    const deps: SolarForecastServiceDeps = {
      layoutRepo: { getBySiteId: vi.fn().mockResolvedValue(makeLayoutRow({
        ...fixture.location, result: null, manualLayout: fixture.manualLayout,
      })) },
      forecastRepo: {
        acquireRefreshLease: vi.fn().mockResolvedValue(true),
        releaseRefreshLease: vi.fn().mockResolvedValue(undefined),
        reserveOpenMeteoSlot: vi.fn().mockResolvedValue({ granted: true }),
        upsertHistoryCohorts: vi.fn().mockResolvedValue(undefined),
        readHistoryCohorts: vi.fn().mockResolvedValue({ sameDayPastForecast, dayAheadPastForecast }),
        upsertCache,
      } as unknown as SolarForecastServiceDeps['forecastRepo'],
      openMeteoClient: new OpenMeteoClient({ fetchImpl, apiKey: null }),
      readActuals: vi.fn().mockResolvedValue(samples === 5 ? actuals : actuals.slice(0, samples)),
    };

    const result = await refreshSolarForecastForSite(
      { id: 'matched-fixture', timezone: fixture.siteTimeZone }, new Date(fixture.now * 1000), deps,
    );
    expect(result.status).toBe('ready');
    const [cached] = upsertCache.mock.calls[0];
    expect(cached.coverageStart.getTime() / 1000).toBe(fixture.coverageStart);
    expect(cached.coverageEnd.getTime() / 1000).toBe(fixture.coverageEnd);
    expect(cached.rawIntervals).toHaveLength(97);
    expect(cached.rawIntervals.every(interval => interval.periodEnd - interval.periodStart === 3600)).toBe(true);
    expect(cached.rawIntervals.some(interval => interval.periodStart === fixture.missingHour)).toBe(false);
    expect(cached.correctionSummary).toMatchObject({
      sameDay: { hourFactors: samples === 5 ? { 13: 0.8 } : {}, samples, fallbackFactor: samples ? 0.8 : 1 },
      dayAhead: { hourFactors: samples === 5 ? { 13: 1.28 } : {}, samples, fallbackFactor: samples ? 1.28 : 1 },
    });
    cached.rawIntervals.forEach((interval, index) => {
      expect(interval.powerKw).toBeCloseTo(fixture.rawPowerKw[index], 8);
      expect(cached.correctedIntervals[index].powerKw)
        .toBeCloseTo((samples ? fixture.correctedPowerKw : fixture.rawPowerKw)[index], 8);
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('caps a manual layout only when every system has an inverter rating', () => {
    const face = { panelCount: 20, panelWatts: 400, azimuthDegrees: 180, tiltDegrees: 20 };
    const manual = (systems: Array<{ inverterAcKw?: number }>) =>
      makeLayoutRow({
        manualLayout: { systems: systems.map(sys => ({ ...sys, faces: [face] })) },
        manualSetAt: new Date('2026-11-21T00:00:00Z'),
      });

    expect(computeForecastConfiguration(site, manual([{ inverterAcKw: 5 }, {}]))!.layout.acClipKw).toBeNull();
    expect(computeForecastConfiguration(site, manual([{ inverterAcKw: 5 }, { inverterAcKw: 6 }]))!.layout.acClipKw).toBe(11);
    expect(computeForecastConfiguration(site, manual([{}]))!.layout.acClipKw).toBeNull();
  });

  it('separates semantic fingerprint from cacheRevision on re-detection', () => {
    const row1 = makeLayoutRow({ detectedAt: new Date('2026-11-20T00:00:00Z') });
    const row2 = makeLayoutRow({ detectedAt: new Date('2026-11-25T00:00:00Z') });

    const cfg1 = computeForecastConfiguration(site, row1)!;
    const cfg2 = computeForecastConfiguration(site, row2)!;

    expect(cfg1.fingerprint).toBe(cfg2.fingerprint);
    expect(cfg1.cacheRevision).not.toBe(cfg2.cacheRevision);

    // Low-confidence detected layout without manual layout is not configured
    const lowConf = makeLayoutRow({
      result: { ...row1.result!, confidence: 'low' },
    });
    expect(computeForecastConfiguration(site, lowConf)).toBeNull();
  });

  it('serves a fresh cache from one joined read without reading the layout, and throttles demand touches to 1/hour', async () => {
    const layoutRow = makeLayoutRow();
    const config = computeForecastConfiguration(site, layoutRow)!;
    const cached = makeCacheRow(config, { fetchedAt: new Date('2026-11-28T11:00:00Z') });
    const scheduleBackground = vi.fn();
    const reserveSlot = vi.fn();
    const touchForecastDemand = vi.fn().mockResolvedValue(undefined);
    const getBySiteId = vi.fn();

    const result = await getSolarForecastForSite(site, {
      now: new Date('2026-11-28T12:00:00Z'),
      scheduleBackground,
      deps: {
        layoutRepo: { getBySiteId },
        forecastRepo: {
          getCacheWithDemand: vi
            .fn()
            .mockResolvedValue(withDemand(cached, new Date('2026-11-28T11:30:00Z'))),
          reserveOpenMeteoSlot: reserveSlot,
          touchForecastDemand,
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
      },
    });

    expect(result).toEqual({
      status: 'ready',
      intervals: cached.correctedIntervals,
      fetchedAtSec: Math.floor(cached.fetchedAt.getTime() / 1000),
      attribution: OPEN_METEO_ATTRIBUTION,
    });
    expect(getBySiteId).not.toHaveBeenCalled();
    expect(scheduleBackground).not.toHaveBeenCalled();
    expect(reserveSlot).not.toHaveBeenCalled();
    expect(touchForecastDemand).not.toHaveBeenCalled();

    // When demand was never recorded (or >1h ago), touchForecastDemand runs once
    await getSolarForecastForSite(site, {
      now: new Date('2026-11-28T12:00:00Z'),
      scheduleBackground,
      deps: {
        layoutRepo: { getBySiteId },
        forecastRepo: {
          getCacheWithDemand: vi.fn().mockResolvedValue(withDemand(cached, null)),
          touchForecastDemand,
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
      },
    });
    expect(touchForecastDemand).toHaveBeenCalledTimes(1);
    expect(touchForecastDemand).toHaveBeenCalledWith('site-1', new Date('2026-11-28T12:00:00Z'));
    expect(getBySiteId).not.toHaveBeenCalled();
  });

  it('does not check cacheRevision on the fast path (invalidation happens on layout writes)', async () => {
    const layoutRow = makeLayoutRow();
    const config = computeForecastConfiguration(site, layoutRow)!;
    const cached = makeCacheRow(config, { cacheRevision: 'some-other-revision' });
    const getBySiteId = vi.fn();
    const result = await getSolarForecastForSite(site, {
      now: new Date('2026-11-28T12:00:00Z'),
      deps: {
        layoutRepo: { getBySiteId },
        forecastRepo: {
          getCacheWithDemand: vi.fn().mockResolvedValue(withDemand(cached, new Date('2026-11-28T11:59:00Z'))),
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
      },
    });
    expect(result.status).toBe('ready');
    expect(getBySiteId).not.toHaveBeenCalled();
  });

  it('reads the layout and throttles the touch from it when the cache is missing', async () => {
    const layoutRow = makeLayoutRow({ lastForecastRequestedAt: new Date('2026-11-28T11:45:00Z') });
    const getBySiteId = vi.fn().mockResolvedValue(layoutRow);
    const touchForecastDemand = vi.fn().mockResolvedValue(undefined);
    const scheduleBackground = vi.fn();
    const result = await getSolarForecastForSite(site, {
      now: new Date('2026-11-28T12:00:00Z'),
      scheduleBackground,
      deps: {
        layoutRepo: { getBySiteId },
        forecastRepo: {
          getCacheWithDemand: vi.fn().mockResolvedValue(null),
          touchForecastDemand,
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
      },
    });
    expect(result).toEqual({ status: 'none' });
    expect(getBySiteId).toHaveBeenCalledTimes(1);
    expect(scheduleBackground).toHaveBeenCalledTimes(1);
    expect(touchForecastDemand).not.toHaveBeenCalled();
  });

  it('returns none without a cache or a usable layout config (e.g. location cleared)', async () => {
    const getBySiteId = vi.fn().mockResolvedValue(makeLayoutRow({ latitude: null, longitude: null }));
    const scheduleBackground = vi.fn();
    const result = await getSolarForecastForSite(site, {
      now: new Date('2026-11-28T12:00:00Z'),
      scheduleBackground,
      deps: {
        layoutRepo: { getBySiteId },
        forecastRepo: {
          getCacheWithDemand: vi.fn().mockResolvedValue(null),
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
      },
    });
    expect(result).toEqual({ status: 'none' });
    expect(scheduleBackground).not.toHaveBeenCalled();
  });

  it('still rejects a stale-but-not-fresh cache whose revision no longer matches the layout (belt and braces)', async () => {
    const layoutRow = makeLayoutRow();
    const config = computeForecastConfiguration(site, layoutRow)!;
    const cached = makeCacheRow(config, {
      cacheRevision: 'old@1',
      fetchedAt: new Date('2026-11-28T08:00:00Z'),
    });
    const scheduleBackground = vi.fn();
    const result = await getSolarForecastForSite(site, {
      now: new Date('2026-11-28T12:00:00Z'),
      scheduleBackground,
      deps: {
        layoutRepo: { getBySiteId: vi.fn().mockResolvedValue(layoutRow) },
        forecastRepo: {
          getCacheWithDemand: vi.fn().mockResolvedValue(withDemand(cached)),
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
      },
    });
    expect(result).toEqual({ status: 'none' });
    expect(scheduleBackground).toHaveBeenCalledTimes(1);
  });

  it('treats post-midnight coverage gap as needing refresh even if fetched <3h ago', async () => {
    const layoutRow = makeLayoutRow();
    const config = computeForecastConfiguration(site, layoutRow)!;
    // Fetched at 23:00 on Nov 28, covers through end of Nov 29 (2026-11-30T00:00Z).
    // At 00:30 on Nov 29, endOfTomorrow is 2026-12-01T00:00Z -> coverage gap!
    const cached = makeCacheRow(config, {
      fetchedAt: new Date('2026-11-28T23:00:00Z'),
      coverageStart: new Date('2026-11-28T00:00:00Z'),
      coverageEnd: new Date('2026-11-30T00:00:00Z'),
    });
    const scheduleBackground = vi.fn();

    const result = await getSolarForecastForSite(site, {
      now: new Date('2026-11-29T00:30:00Z'),
      allowBlockingRefresh: false,
      scheduleBackground,
      deps: {
        layoutRepo: { getBySiteId: vi.fn().mockResolvedValue(layoutRow) },
        forecastRepo: {
          getCacheWithDemand: vi.fn().mockResolvedValue(withDemand(cached)),
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
      },
    });

    expect(result).toEqual({ status: 'none' });
    expect(scheduleBackground).toHaveBeenCalledTimes(1);
  });

  it('serves 3-6h stale cache immediately and triggers background refresh', async () => {
    const layoutRow = makeLayoutRow();
    const config = computeForecastConfiguration(site, layoutRow)!;
    const cached = makeCacheRow(config, { fetchedAt: new Date('2026-11-28T08:00:00Z') });
    const scheduleBackground = vi.fn();

    const result = await getSolarForecastForSite(site, {
      now: new Date('2026-11-28T12:00:00Z'), // 4h old
      scheduleBackground,
      deps: {
        layoutRepo: { getBySiteId: vi.fn().mockResolvedValue(layoutRow) },
        forecastRepo: {
          getCacheWithDemand: vi.fn().mockResolvedValue(withDemand(cached)),
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
      },
    });

    expect(result.status).toBe('ready');
    expect(scheduleBackground).toHaveBeenCalledTimes(1);
  });

  it('falls back to status: none with no attribution when >6h expired, 429 deferred, or error', async () => {
    const layoutRow = makeLayoutRow();
    const config = computeForecastConfiguration(site, layoutRow)!;
    const expired = makeCacheRow(config, { fetchedAt: new Date('2026-11-28T04:00:00Z') });
    const recordDeferral = vi.fn().mockResolvedValue(undefined);
    const releaseLease = vi.fn().mockResolvedValue(undefined);

    const result = await getSolarForecastForSite(site, {
      now: new Date('2026-11-28T12:00:00Z'), // 8h old
      allowBlockingRefresh: true,
      deps: {
        layoutRepo: { getBySiteId: vi.fn().mockResolvedValue(layoutRow) },
        forecastRepo: {
          getCacheWithDemand: vi.fn().mockResolvedValue(withDemand(expired)),
          acquireRefreshLease: vi.fn().mockResolvedValue(true),
          releaseRefreshLease: releaseLease,
          reserveOpenMeteoSlot: vi.fn().mockResolvedValue({ granted: true }),
          recordOpenMeteoDeferral: recordDeferral,
        } as unknown as SolarForecastServiceDeps['forecastRepo'],
        openMeteoClient: {
          forecast: vi.fn().mockRejectedValue(
            new OpenMeteoClientError('deferred', '429', {
              status: 429,
              deferredUntil: new Date('2026-11-28T13:00:00Z'),
            }),
          ),
        } as unknown as SolarForecastServiceDeps['openMeteoClient'],
      },
    });

    expect(result).toEqual({ status: 'none' });
    expect(recordDeferral).toHaveBeenCalledWith(new Date('2026-11-28T13:00:00Z'));
    expect(releaseLease).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent in-process refreshes into a single Open-Meteo call', async () => {
    const layoutRow = makeLayoutRow();
    const config = computeForecastConfiguration(site, layoutRow)!;
    const now = new Date('2026-11-28T12:00:00Z');
    const forecastMock = vi.fn().mockImplementation(
      () =>
        new Promise(resolve =>
          setTimeout(
            () =>
              resolve({
                utc_offset_seconds: 0,
                hourly_units: {},
                hourly: {
                  time: [1795867200],
                  shortwave_radiation: [500],
                  direct_normal_irradiance: [600],
                  diffuse_radiation: [100],
                },
              }),
            20,
          ),
        ),
    );
    const savedRow = makeCacheRow(config, { fetchedAt: now });

    const deps: SolarForecastServiceDeps = {
      layoutRepo: { getBySiteId: vi.fn().mockResolvedValue(layoutRow) },
      forecastRepo: {
        acquireRefreshLease: vi.fn().mockResolvedValue(true),
        releaseRefreshLease: vi.fn().mockResolvedValue(undefined),
        reserveOpenMeteoSlot: vi.fn().mockResolvedValue({ granted: true }),
        upsertHistoryCohorts: vi.fn().mockResolvedValue(undefined),
        readHistoryCohorts: vi.fn().mockResolvedValue({ sameDayPastForecast: [], dayAheadPastForecast: [] }),
        upsertCache: vi.fn().mockResolvedValue(savedRow),
      } as unknown as SolarForecastServiceDeps['forecastRepo'],
      openMeteoClient: { forecast: forecastMock } as unknown as SolarForecastServiceDeps['openMeteoClient'],
      readActuals: vi.fn().mockResolvedValue([]),
      computeForecastWasm: vi.fn().mockResolvedValue([
        { periodStart: 1795867200, periodEnd: 1795870800, powerKw: 3.2 },
      ]),
      correctForecastWasm: vi.fn().mockResolvedValue({
        sameDay: { hourFactors: {}, fallbackFactor: 1, samples: 0 },
        dayAhead: { hourFactors: {}, fallbackFactor: 1, samples: 0 },
        intervals: [{ periodStart: 1795867200, periodEnd: 1795870800, powerKw: 3.0 }],
      }),
    };

    const [r1, r2] = await Promise.all([
      refreshSolarForecastForSite(site, now, deps),
      refreshSolarForecastForSite(site, now, deps),
    ]);

    expect(forecastMock).toHaveBeenCalledTimes(1);
    expect(r1.status).toBe('ready');
    expect(r2.status).toBe('ready');
  });

  it('passes the layout updatedAt to upsertCache and returns none when the guarded write is rejected', async () => {
    const layoutRow = makeLayoutRow({ updatedAt: new Date('2026-11-20T01:02:03.456Z') });
    const now = new Date('2026-11-28T12:00:00Z');
    const upsertCache = vi.fn().mockResolvedValue(null);
    const deps: SolarForecastServiceDeps = {
      layoutRepo: { getBySiteId: vi.fn().mockResolvedValue(layoutRow) },
      forecastRepo: {
        acquireRefreshLease: vi.fn().mockResolvedValue(true),
        releaseRefreshLease: vi.fn().mockResolvedValue(undefined),
        reserveOpenMeteoSlot: vi.fn().mockResolvedValue({ granted: true }),
        upsertHistoryCohorts: vi.fn().mockResolvedValue(undefined),
        readHistoryCohorts: vi.fn().mockResolvedValue({ sameDayPastForecast: [], dayAheadPastForecast: [] }),
        upsertCache,
      } as unknown as SolarForecastServiceDeps['forecastRepo'],
      openMeteoClient: {
        forecast: vi.fn().mockResolvedValue({
          utc_offset_seconds: 0,
          hourly_units: {},
          hourly: { time: [1795867200], shortwave_radiation: [500], direct_normal_irradiance: [600], diffuse_radiation: [100] },
        }),
      } as unknown as SolarForecastServiceDeps['openMeteoClient'],
      readActuals: vi.fn().mockResolvedValue([]),
      computeForecastWasm: vi.fn().mockResolvedValue([{ periodStart: 1795867200, periodEnd: 1795870800, powerKw: 3.2 }]),
      correctForecastWasm: vi.fn().mockResolvedValue({
        sameDay: { hourFactors: {}, fallbackFactor: 1, samples: 0 },
        dayAhead: { hourFactors: {}, fallbackFactor: 1, samples: 0 },
        intervals: [{ periodStart: 1795867200, periodEnd: 1795870800, powerKw: 3.0 }],
      }),
    };

    const result = await refreshSolarForecastForSite(site, now, deps);

    expect(upsertCache).toHaveBeenCalledWith(
      expect.objectContaining({ layoutUpdatedAt: new Date('2026-11-20T01:02:03.456Z') }),
    );
    expect(result).toEqual({ status: 'none' });
  });
});
