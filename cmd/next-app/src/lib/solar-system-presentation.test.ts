import { describe, expect, it } from 'vitest';
import type { SiteHistoryOnboardingRow } from './history-onboarding-repo';
import type { SiteSolarLayoutRow } from './solar-layout-repo';
import {
  SolarSystemCompass,
  buildSolarSystemPresentation,
  resolveEffectiveSolarLayout,
} from './solar-system-presentation';

function makeOnboarding(overrides: Partial<SiteHistoryOnboardingRow> = {}): SiteHistoryOnboardingRow {
  return {
    siteId: 'site-1',
    status: 'active',
    pauseReason: null,
    finishReason: null,
    checkedUntil: '2026-11-28',
    oldestChecked: '2026-11-20',
    historyStart: '2024-01-01',
    lastAssessedCheckedDays: 0,
    detectedTargets: null,
    sortedCheckedDays: null,
    producingDays: null,
    clearDays: null,
    lastOutlook: null,
    daysWithData: 8,
    dayLedgerFirstDay: null,
    dayLedgerTypes: '',
    checkpointRanAt: null,
    checkpointAzimuthRange90: null,
    failures: 0,
    nextAttemptAt: null,
    waitReason: null,
    lockId: null,
    lockExpiresAt: null,
    updatedAt: new Date('2026-11-28T12:00:00Z'),
    createdAt: new Date('2026-11-28T12:00:00Z'),
    ...overrides,
  };
}

function makeLayout(overrides: Partial<SiteSolarLayoutRow> = {}): SiteSolarLayoutRow {
  return {
    siteId: 'site-1',
    latitude: 45.52,
    longitude: -122.68,
    locationSource: 'searched',
    locationSetAt: new Date('2026-11-28T12:00:00Z'),
    result: null,
    status: 'pending',
    detectedAt: null,
    attemptedAt: null,
    detectorVersion: null,
    resultLatitude: null,
    resultLongitude: null,
    resultLocationSource: null,
    manualLayout: null,
    manualSetAt: null,
    revealOwed: false,
    updatedAt: new Date('2026-11-28T12:00:00Z'),
    ...overrides,
  };
}

describe('solar-system-presentation', () => {
  it('formats compass directions', () => {
    expect(SolarSystemCompass.abbreviation(180)).toBe('S');
    expect(SolarSystemCompass.abbreviation(202)).toBe('SSW');
    expect(SolarSystemCompass.name(202)).toBe('south-southwest');
  });

  it('shows loading banner while active and location is set', () => {
    const pres = buildSolarSystemPresentation({
      onboarding: makeOnboarding(),
      solarLayout: makeLayout(),
    });
    expect(pres.phase).toBe('loading');
    expect(pres.rowValue).toBe('Loading');
    expect(pres.countsText).toBe('8 days downloaded');
    expect(pres.showsBanner).toBe(true);
    expect(pres.bannerMode).toBe('loading');
  });

  it('exposes the account Tesla retry time as ISO, or null', () => {
    const retry = new Date('2026-11-29T18:30:00.000Z');
    const withRetry = buildSolarSystemPresentation({
      onboarding: makeOnboarding(),
      solarLayout: makeLayout(),
      userRetryAfter: retry,
    });
    expect(withRetry.teslaRetryAfter).toBe(retry.toISOString());
    const without = buildSolarSystemPresentation({ onboarding: makeOnboarding(), solarLayout: makeLayout() });
    expect(without.teslaRetryAfter).toBeNull();
  });

  it('says onboarding starts soon when nothing has run yet', () => {
    const pres = buildSolarSystemPresentation({
      onboarding: null,
      solarLayout: makeLayout(),
      storedHistory: null,
    });
    expect(pres.phase).toBe('loading');
    expect(pres.statusLine).toBe('Starts soon');
  });

  it('shows needsLocation banner when location is missing', () => {
    const pres = buildSolarSystemPresentation({
      onboarding: makeOnboarding(),
      solarLayout: makeLayout({ latitude: null, longitude: null, locationSource: null, locationSetAt: null }),
    });
    expect(pres.phase).toBe('needsLocation');
    expect(pres.rowValue).toBe('Needs Location');
    expect(pres.showsBanner).toBe(true);
    expect(pres.bannerMode).toBe('needsLocation');
  });

  it('shows found banner when revealOwed is true and hides it once acknowledged', () => {
    const detectedLayout = makeLayout({
      status: 'detected',
      revealOwed: true,
      result: {
        status: 'detected',
        confidence: 'high',
        reasons: [],
        planes: [{ azimuth: 202, tilt: 22, dcKwp: 8.8, effectiveKw: 8.0, azimuthRange90: [190, 214], tiltRange90: [18, 26] }],
        historyDays: 90,
        clearDays: 21,
      },
    });
    const owed = buildSolarSystemPresentation({
      onboarding: makeOnboarding({ status: 'finished', finishReason: 'layout_found' }),
      solarLayout: detectedLayout,
    });
    expect(owed.phase).toBe('foundFinal');
    expect(owed.showsBanner).toBe(true);
    expect(owed.bannerMode).toBe('found');
    expect(owed.bannerDetailText).toBe('8.8 kW · facing south-southwest');

    const acked = buildSolarSystemPresentation({
      onboarding: makeOnboarding({ status: 'finished', finishReason: 'layout_found' }),
      solarLayout: { ...detectedLayout, revealOwed: false },
    });
    expect(acked.showsBanner).toBe(false);
  });

  it('prefers manualLayout and falls back to largest detected plane for omitted azimuth/tilt', () => {
    const effective = resolveEffectiveSolarLayout(
      makeLayout({
        status: 'detected',
        result: {
          status: 'detected',
          confidence: 'medium',
          reasons: [],
          planes: [{ azimuth: 195, tilt: 25, dcKwp: 5.0, effectiveKw: 4.5, azimuthRange90: [185, 205], tiltRange90: [20, 30] }],
          historyDays: 60,
          clearDays: 15,
        },
        manualLayout: {
          systems: [{ faces: [{ panelCount: 12, panelWatts: 400 }] }],
        },
      }),
    );
    expect(effective).toEqual({
      isManual: true,
      totalDcKwp: 4.8,
      confidence: 'manual',
      planes: [{ label: undefined, dcKwp: 4.8, azimuth: 195, tilt: 25, isManual: true }],
    });
  });

  it('surfaces stored EnergyDayArchive counts and date range even when onboarding has not run yet', () => {
    const pres = buildSolarSystemPresentation({
      onboarding: null,
      solarLayout: makeLayout(),
      storedHistory: {
        storedDays: 142,
        earliestDay: '2026-07-09',
        latestDay: '2026-11-28',
      },
    });
    expect(pres.downloadedDays).toBe(142);
    expect(pres.historyRangeText).toBe('Jul 9 – Nov 28, 2026');
    expect(pres.countsText).toBe('142 days downloaded');
    expect(pres.checkedDays).toBe(0);
    expect(pres.isOnboardingActive).toBe(false);
  });

  it('computes checkedDays and active progress when onboarding is running', () => {
    const pres = buildSolarSystemPresentation({
      onboarding: makeOnboarding({ checkedUntil: '2026-11-28', oldestChecked: '2026-10-29', status: 'active' }),
      solarLayout: makeLayout(),
      storedHistory: {
        storedDays: 30,
        earliestDay: '2026-10-29',
        latestDay: '2026-11-28',
      },
    });
    expect(pres.checkedDays).toBe(30);
    expect(pres.isOnboardingActive).toBe(true);
    expect(pres.downloadedDays).toBe(30);
  });
});
