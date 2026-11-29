import { describe, expect, it, vi } from 'vitest';
import type { SiteHistoryOnboardingRow, SaveOnboardingProgressInput } from './history-onboarding-repo';
import {
  PARTIAL_RETRIES,
  runOnboardingStepForSite,
  type OnboardingServiceDeps,
} from './history-onboarding-service';
import type { SiteSolarLayoutRow } from './solar-layout-repo';
import type { SiteWithTariffs } from './db';
import { TeslaRateLimitError } from './tesla-client';
import { TeslaRefreshBackoffError } from './tesla-refresh-outcome';
import { evaluateHistoryCheckpointWasm } from './solar-layout-wasm';

function makeSite(overrides: Partial<SiteWithTariffs> = {}): SiteWithTariffs {
  return {
    id: 'site-1',
    user_id: 'user-1',
    token_owner_id: 'user-1',
    name: 'Home',
    utility: 'PGE',
    updated: new Date('2026-11-28T12:00:00Z'),
    installed: new Date('2024-01-01T00:00:00Z'),
    timezone: 'America/Los_Angeles',
    billing_start_day: 1,
    billing_start_day_confirmed_at: new Date('2026-11-28T12:00:00Z'),
    timezone_display_mode: 'SITE',
    sankey_renderer: 'direct',
    last_live_refresh_at: 0,
    last_live_claim_at: 0,
    live_status_cache: null,
    json: {},
    tariffs: [],
    ...overrides,
  };
}

function makeOnboarding(overrides: Partial<SiteHistoryOnboardingRow> = {}): SiteHistoryOnboardingRow {
  return {
    siteId: 'site-1',
    status: 'active',
    pauseReason: null,
    finishReason: null,
    checkedUntil: '2026-11-28',
    oldestChecked: '2026-11-28',
    historyStart: '2024-01-01',
    lastAssessedCheckedDays: 0,
    detectedTargets: null,
    sortedCheckedDays: null,
    producingDays: null,
    clearDays: null,
    lastOutlook: null,
    daysWithData: 0,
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

function makeDeps(overrides: Partial<OnboardingServiceDeps> = {}): {
  deps: OnboardingServiceDeps;
  savedCalls: SaveOnboardingProgressInput[];
  pausedCalls: Array<{ siteId: string; reason: string }>;
  retryAfterCalls: Array<{ userId: string; retryAt: Date }>;
} {
  const savedCalls: SaveOnboardingProgressInput[] = [];
  const pausedCalls: Array<{ siteId: string; reason: string }> = [];
  const retryAfterCalls: Array<{ userId: string; retryAt: Date }> = [];

  const deps: OnboardingServiceDeps = {
    siteRepo: {
      getSite: vi.fn().mockResolvedValue(makeSite()),
      getHistoryBackfillFrom: vi.fn().mockResolvedValue(null),
      repairConnection: vi.fn().mockResolvedValue(null),
    },
    onboardingRepo: {
      getBySiteId: vi.fn().mockResolvedValue(makeOnboarding()),
      ensureActive: vi.fn().mockResolvedValue(makeOnboarding()),
      claimLease: vi.fn().mockResolvedValue(makeOnboarding({ status: 'running', lockId: 'lock-1' })),
      claimNextDue: vi.fn().mockResolvedValue([]),
      saveProgress: vi.fn().mockImplementation(async (_siteId, _lockId, input: SaveOnboardingProgressInput) => {
        savedCalls.push(input);
        return makeOnboarding({
          status: input.status,
          finishReason: input.finishReason ?? null,
          oldestChecked: input.oldestChecked,
          failures: input.failures,
          nextAttemptAt: input.nextAttemptAt,
          waitReason: input.waitReason,
        });
      }),
      pauseForAuth: vi.fn().mockImplementation(async (siteId: string, _lockId: string, reason: 'reconnect_tesla' | 'sign_in') => {
        pausedCalls.push({ siteId, reason });
        return makeOnboarding({ status: 'paused', pauseReason: reason });
      }),
      getUserHistoryRetryAfter: vi.fn().mockResolvedValue(null),
      setUserHistoryRetryAfter: vi.fn().mockImplementation(async (userId: string, retryAt: Date) => {
        retryAfterCalls.push({ userId, retryAt });
      }),
    },
    solarLayoutRepo: {
      getBySiteId: vi.fn().mockResolvedValue(makeLayout()),
      saveDetectionResult: vi.fn().mockResolvedValue(makeLayout({ status: 'detected' })),
      saveDetectionFailure: vi.fn().mockResolvedValue(makeLayout({ status: 'not-enough-history' })),
    },
    planMissingWindows: vi.fn().mockResolvedValue([{ start: new Date(), end: new Date() }]),
    createTeslaClientForSite: vi.fn().mockResolvedValue({} as never),
    ensureDataForRange: vi.fn().mockResolvedValue({ complete: true, totalWindows: 1 }),
    readSolarDays: vi.fn().mockResolvedValue([]),
    classifySolarDays: vi.fn().mockResolvedValue({ days: {}, clearDays: 0, producingDays: 0 }),
    evaluateCheckpoint: vi.fn().mockResolvedValue({
      sortDue: false,
      detectionDue: false,
      reachedTargets: [],
      finishReason: null,
    }),
    detectSolarLayout: vi.fn().mockResolvedValue({
      result: { status: 'not-enough-history', reasons: [], planes: [], historyDays: 0, clearDays: 0 },
      forecastLayout: null,
      historyOutlook: 'moreHistoryMayHelp',
    }),
    now: () => new Date('2026-11-28T18:00:00Z'),
    lockIdFactory: () => 'lock-1',
    ...overrides,
  };

  return { deps, savedCalls, pausedCalls, retryAfterCalls };
}

describe('history-onboarding-service', () => {
  it('returns leased immediately when another worker holds the lease', async () => {
    const { deps } = makeDeps();
    vi.mocked(deps.onboardingRepo!.claimLease).mockResolvedValueOnce(null);

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('leased');
    expect(deps.planMissingWindows).not.toHaveBeenCalled();
    expect(deps.createTeslaClientForSite).not.toHaveBeenCalled();
  });

  it('walks 3-day slices and advances oldestChecked only on complete slice', async () => {
    const { deps, savedCalls } = makeDeps();
    const res = await runOnboardingStepForSite('site-1', { deps });

    expect(res.outcome).toBe('advanced');
    expect(savedCalls).toHaveLength(1);
    expect(savedCalls[0].oldestChecked).toBe('2026-11-25');
    expect(savedCalls[0].failures).toBe(0);
  });

  it('keeps oldestChecked unchanged on partial slice and backs off after PARTIAL_RETRIES', async () => {
    const { deps, savedCalls } = makeDeps({
      ensureDataForRange: vi.fn().mockResolvedValue({ complete: false, totalWindows: 2 }),
    });
    vi.mocked(deps.onboardingRepo!.claimLease).mockResolvedValueOnce(
      makeOnboarding({ status: 'running', lockId: 'lock-1', failures: PARTIAL_RETRIES - 1 }),
    );

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('waiting');
    if (res.outcome === 'waiting') {
      expect(res.reason).toBe('retrying');
    }
    expect(savedCalls[0].oldestChecked).toBe('2026-11-28');
    expect(savedCalls[0].failures).toBe(PARTIAL_RETRIES);
    expect(savedCalls[0].nextAttemptAt).not.toBeNull();
  });

  it('sets busy wait when import lock is held (totalWindows === 0)', async () => {
    const { deps, savedCalls } = makeDeps({
      ensureDataForRange: vi.fn().mockResolvedValue({ complete: false, totalWindows: 0 }),
    });

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('waiting');
    if (res.outcome === 'waiting') {
      expect(res.reason).toBe('busy');
    }
    expect(savedCalls[0].oldestChecked).toBe('2026-11-28');
    expect(savedCalls[0].waitReason).toBe('busy');
  });

  it('persists User.tesla_history_retry_after and returns rate_limited on TeslaRateLimitError', async () => {
    const retryAt = new Date('2026-11-28T18:10:00Z');
    const { deps, retryAfterCalls, savedCalls } = makeDeps({
      ensureDataForRange: vi.fn().mockRejectedValue(new TeslaRateLimitError(retryAt, 'header')),
    });

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('rate_limited');
    if (res.outcome === 'rate_limited') {
      expect(res.retryAfterSeconds).toBe(600);
    }
    expect(retryAfterCalls).toEqual([{ userId: 'user-1', retryAt }]);
    expect(savedCalls[0].waitReason).toBe('tesla_limited');
    expect(savedCalls[0].nextAttemptAt).toEqual(retryAt);
  });

  it('pauses for reconnect_tesla when client is missing and repairConnection returns null', async () => {
    const { deps, pausedCalls } = makeDeps({
      createTeslaClientForSite: vi.fn().mockResolvedValue(null),
    });

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('paused');
    if (res.outcome === 'paused') {
      expect(res.reason).toBe('reconnect_tesla');
    }
    expect(pausedCalls).toEqual([{ siteId: 'site-1', reason: 'reconnect_tesla' }]);
  });

  it('handles TeslaRefreshBackoffError with retrying wait', async () => {
    const retryAfter = new Date('2026-11-28T18:05:00Z').getTime();
    const { deps, savedCalls } = makeDeps({
      ensureDataForRange: vi.fn().mockRejectedValue(new TeslaRefreshBackoffError(retryAfter)),
    });

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('waiting');
    if (res.outcome === 'waiting') {
      expect(res.reason).toBe('retrying');
    }
    expect(savedCalls[0].waitReason).toBe('retrying');
  });

  it('finishes with layout_already_usable at 14d when high-confidence layout already exists', async () => {
    const { deps, savedCalls } = makeDeps();
    vi.mocked(deps.onboardingRepo!.claimLease).mockResolvedValueOnce(
      makeOnboarding({
        status: 'running',
        lockId: 'lock-1',
        checkedUntil: '2026-11-28',
        oldestChecked: '2026-11-17', // -3d => 2026-11-14 => 14 checked days
      }),
    );
    vi.mocked(deps.solarLayoutRepo!.getBySiteId).mockResolvedValueOnce(
      makeLayout({
        result: {
          status: 'detected',
          confidence: 'high',
          reasons: [],
          planes: [{ azimuth: 180, tilt: 20, dcKwp: 6.4, effectiveKw: 6.0, azimuthRange90: [170, 190], tiltRange90: [15, 25] }],
          historyDays: 60,
          clearDays: 20,
        },
      }),
    );

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('finished');
    if (res.outcome === 'finished') {
      expect(res.reason).toBe('layout_already_usable');
    }
    expect(deps.detectSolarLayout).not.toHaveBeenCalled();
    expect(savedCalls[0].status).toBe('finished');
  });

  it('finishes with location_needed at 90d when location is missing', async () => {
    const { deps } = makeDeps();
    vi.mocked(deps.onboardingRepo!.claimLease).mockResolvedValueOnce(
      makeOnboarding({
        status: 'running',
        lockId: 'lock-1',
        checkedUntil: '2026-11-28',
        oldestChecked: '2026-09-02', // -3d => 2026-08-30 => 90 checked days
      }),
    );
    vi.mocked(deps.solarLayoutRepo!.getBySiteId).mockResolvedValueOnce(
      makeLayout({ latitude: null, longitude: null, locationSource: null, locationSetAt: null }),
    );

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('finished');
    if (res.outcome === 'finished') {
      expect(res.reason).toBe('location_needed');
    }
  });

  it('runs coarse checkpoint at 60d and finishes with no_solar_production at 90d when producingDays === 0', async () => {
    const { deps } = makeDeps();
    vi.mocked(deps.onboardingRepo!.claimLease).mockResolvedValueOnce(
      makeOnboarding({
        status: 'running',
        lockId: 'lock-1',
        checkedUntil: '2026-11-28',
        oldestChecked: '2026-09-02', // -3d => 90d
        sortedCheckedDays: 60,
      }),
    );
    vi.mocked(deps.classifySolarDays!).mockResolvedValueOnce({
      days: { '2026-08-30': 'none' },
      clearDays: 0,
      producingDays: 0,
    });

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('finished');
    if (res.outcome === 'finished') {
      expect(res.reason).toBe('no_solar_production');
    }
  });

  it('fast-forwards straight to the 60d checkpoint when history is already stored in EnergyDayArchive', async () => {
    const { deps, savedCalls } = makeDeps({
      planMissingWindows: vi.fn().mockResolvedValue([]),
    });

    const res = await runOnboardingStepForSite('site-1', { deps });
    expect(res.outcome).toBe('advanced');
    expect(deps.createTeslaClientForSite).not.toHaveBeenCalled();
    expect(savedCalls[0].oldestChecked).toBe('2026-09-29'); // 60 days before 2026-11-28
    expect(deps.classifySolarDays).toHaveBeenCalledTimes(1);
  });

  describe('post-detection check judges the kept row', () => {
    const plane = { azimuth: 180, tilt: 20, dcKwp: 6.4, effectiveKw: 6.0, azimuthRange90: [170, 190] as [number, number], tiltRange90: [15, 25] as [number, number] };
    const keptRow = (confidence: 'high' | 'medium') =>
      makeLayout({
        status: 'detected',
        result: { status: 'detected', confidence, reasons: [], planes: [plane], historyDays: 60, clearDays: 20 },
      });

    async function runWithKeptRow(
      kept: SiteSolarLayoutRow,
      detection: Awaited<ReturnType<NonNullable<OnboardingServiceDeps['detectSolarLayout']>>>,
    ) {
      const { deps, savedCalls } = makeDeps({
        detectSolarLayout: vi.fn().mockResolvedValue(detection),
        solarLayoutRepo: {
          getBySiteId: vi.fn().mockResolvedValue(makeLayout()),
          saveDetectionResult: vi.fn().mockResolvedValue(kept),
          saveDetectionFailure: vi.fn().mockResolvedValue(kept),
        },
        classifySolarDays: vi.fn().mockResolvedValue({ days: {}, clearDays: 5, producingDays: 10 }),
        // The pre-detection check says detection is due; the post-detection check is the real one.
        evaluateCheckpoint: vi
          .fn()
          .mockResolvedValueOnce({ sortDue: false, detectionDue: true, reachedTargets: ['clear15'], finishReason: null })
          .mockImplementation(evaluateHistoryCheckpointWasm),
      });
      vi.mocked(deps.onboardingRepo!.claimLease).mockResolvedValueOnce(
        makeOnboarding({ status: 'running', lockId: 'lock-1', checkedUntil: '2026-11-28', oldestChecked: '2026-10-02' }),
      );
      await runOnboardingStepForSite('site-1', { deps });
      return savedCalls[0];
    }

    it('keeps improving when a usable medium layout survives a failed detection', async () => {
      const saved = await runWithKeptRow(keptRow('medium'), {
        result: { status: 'failed', reasons: [], planes: [], historyDays: 14, clearDays: 5 },
        forecastLayout: null,
        historyOutlook: 'moreHistoryMayHelp',
      } as never);
      expect(saved.status).toBe('active');
      expect(saved.finishReason ?? null).toBeNull();
    });

    it('finishes layout_found when the kept row is high', async () => {
      const saved = await runWithKeptRow(keptRow('high'), {
        result: { status: 'detected', confidence: 'medium', reasons: [], planes: [plane], historyDays: 14, clearDays: 5 },
        forecastLayout: { confidence: 'medium' },
        historyOutlook: 'moreHistoryMayHelp',
      } as never);
      expect(saved.finishReason).toBe('layout_found');
    });
  });
});
