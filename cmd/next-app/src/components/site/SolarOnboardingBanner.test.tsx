import { describe, expect, it } from 'vitest';
import type { SiteHistoryOnboardingRow } from '@/lib/history-onboarding-repo';
import { readStepResponse, shouldStepOnboardingOnLoad } from './SolarOnboardingBanner';

function makeOnboarding(status: SiteHistoryOnboardingRow['status']): SiteHistoryOnboardingRow {
  return {
    siteId: 's1',
    status,
    pauseReason: null,
    finishReason: null,
    checkedUntil: '2026-11-28',
    oldestChecked: '2026-11-28',
    historyStart: null,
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
    updatedAt: new Date('2026-11-28T00:00:00Z'),
    createdAt: new Date('2026-11-28T00:00:00Z'),
  };
}

describe('shouldStepOnboardingOnLoad', () => {
  it('bootstraps onboarding when no row exists yet and no manual layout is configured', () => {
    expect(shouldStepOnboardingOnLoad(null, { hasManualLayout: false })).toBe(true);
    expect(shouldStepOnboardingOnLoad(null, { hasManualLayout: true })).toBe(false);
  });

  it('steps active/running onboarding and skips finished/paused onboarding', () => {
    expect(shouldStepOnboardingOnLoad(makeOnboarding('active'), { hasManualLayout: false })).toBe(true);
    expect(shouldStepOnboardingOnLoad(makeOnboarding('running'), { hasManualLayout: false })).toBe(true);
    expect(shouldStepOnboardingOnLoad(makeOnboarding('finished'), { hasManualLayout: false })).toBe(false);
    expect(shouldStepOnboardingOnLoad(makeOnboarding('paused'), { hasManualLayout: false })).toBe(false);
  });
});

describe('readStepResponse', () => {
  const body = {
    outcome: 'advanced',
    onboarding: makeOnboarding('active'),
    solarLayout: null,
    presentation: { showsBanner: true, hasManualLayout: false },
  };

  it('accepts a successful step and the structured 529 rate-limit response', () => {
    expect(readStepResponse(200, body)?.outcome).toBe('advanced');
    expect(readStepResponse(529, { ...body, outcome: 'rate_limited', retryAfterSeconds: 60 })?.retryAfterSeconds).toBe(60);
  });

  it('rejects error responses so the banner keeps its last state', () => {
    expect(readStepResponse(401, { error: 'Unauthorized' })).toBeNull();
    expect(readStepResponse(500, body)).toBeNull();
    expect(readStepResponse(200, { error: 'oops' })).toBeNull();
    expect(readStepResponse(200, null)).toBeNull();
  });
});
