import { describe, expect, it } from 'vitest';
import type { SiteLoadProfile } from '@/lib/smart-shift-jobs';
import { buildSmartShiftPresentation } from '@/lib/smart-shift-presentation';
import type { SmartShiftViewModel } from '@/lib/smart-shift-service';
import { reconcileRefreshedSmartShift, resolveServerUpdate } from './SmartShiftView';

function makeJob(id: string, name: string, isSelected: boolean, sortOrder: number): SiteLoadProfile {
  return {
    id,
    name,
    kind: 'appliance',
    energyKwh: 3,
    durationHours: 2,
    carSettings: null,
    size: 'medium',
    actionVerb: 'run',
    symbol: null,
    isSelected,
    isLastEv: false,
    sortOrder,
  };
}

function makeReadyModel(jobs: SiteLoadProfile[], selectedJobId: string): SmartShiftViewModel {
  const nowSec = Math.floor(Date.parse('2026-11-28T16:00:00Z') / 1000);
  const recEnd = nowSec + 2 * 3600;
  return {
    state: 'ready',
    site: { id: 's1', name: 'Home', timezone: 'UTC' },
    currencyCode: 'USD',
    nowSec,
    billingCycleEndSec: nowSec + 5 * 86400,
    balanceSourceTimeSec: nowSec,
    minorUnit: 0.01,
    jobs,
    selectedJobId,
    timing: {
      hasTariff: true,
      hasCycleData: true,
      activeIsCheapest: true,
      periods: [],
      pricingPeriods: [
        {
          name: 'OFF_PEAK',
          marginalCost: 0.15,
          basis: 'buyRate',
          cycleNetExportKwh: -10,
          isActive: true,
          nextStartPhrase: null,
          buyRate: 0.15,
          sellRate: 0.04,
        },
      ],
      tariffTimeline: [
        {
          start: nowSec - 3600,
          end: recEnd + 3600,
          periodKey: 'OFF_PEAK',
          name: 'OFF_PEAK',
          buyRate: 0.15,
          sellRate: 0.04,
        },
      ],
      nextStartPhraseByKey: {},
    },
    evaluations: jobs.map((job) => ({
      profileId: job.id,
      projection: 'flat',
      comparison: {
        costNow: 0.45,
        recommendedStart: nowSec,
        recommendedEnd: recEnd,
        recommendedCost: 0.45,
        savings: 0,
        bestAlternativeSavings: 0,
        estimatedSolarContribution: 0,
        horizonStart: nowSec,
        horizonEnd: nowSec + 86400,
        evaluatedStarts: [nowSec],
        assumptions: [],
        hasUnobservedBalance: false,
        periodSwitches: [],
        projectionEnd: recEnd,
        projectionEndsAtRateChange: false,
        safetyEnd: recEnd,
        usesHistory: false,
        lanes: [
          {
            periodKey: 'OFF_PEAK',
            startKwh: -10,
            recommended: [],
            startNow: [],
            projectedKwh: -10,
            projectedAfterRecommendedKwh: -13,
            projectedAfterStartNowKwh: -13,
          },
        ],
        safety: { kind: 'nowSafe' },
      },
      summary: {
        kind: 'nowBest',
        costNow: 0.45,
      },
    })),
    unavailableReason: null,
    usesSolar: false,
    solarAttribution: null,
    forecastStatus: 'none',
    forecastFetchedAtSec: null,
    energyDataThrough: '2026-11-28T16:00:00Z',
    calculatedAt: '2026-11-28T16:00:00Z',
  };
}

describe('reconcileRefreshedSmartShift', () => {
  it('applies refreshed server model while preserving the user-selected job', () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const refreshedModel = makeReadyModel(jobs, 'j1');
    const serverPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    const reconciled = reconcileRefreshedSmartShift({
      nextModel: refreshedModel,
      nextPresentation: serverPresentation,
      currentSelectedJobId: 'j2',
      currentChoice: 'recommended',
      previousModelState: 'ready',
    });

    expect(reconciled.model).toBe(refreshedModel);
    expect(reconciled.selectedJobId).toBe('j2');
    expect(reconciled.presentation?.kind).toBe('verdict');
    if (reconciled.presentation?.kind === 'verdict') {
      expect(reconciled.presentation.verdict.title.toLowerCase()).toContain('dryer');
    }
    expect(reconciled.selectedChoice).toBe('now');
  });

  it('transitions cleanly from an initially unavailable model to a refreshed ready model', () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const refreshedModel = makeReadyModel(jobs, 'j1');
    const serverPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    const reconciled = reconcileRefreshedSmartShift({
      nextModel: refreshedModel,
      nextPresentation: serverPresentation,
      currentSelectedJobId: null,
      currentChoice: 'recommended',
      previousModelState: 'unavailable',
    });

    expect(reconciled.selectedJobId).toBe('j1');
    expect(reconciled.presentation?.kind).toBe('verdict');
  });
});

describe('resolveServerUpdate', () => {
  const jobs = [makeJob('car', 'Car', false, 0), makeJob('j2', 'Dryer', true, 1)];
  const model = makeReadyModel(jobs, 'car');
  const carPresentation = buildSmartShiftPresentation(model, { jobId: 'car' });

  it('keeps a job the user selected while the car edit was in flight', () => {
    const update = resolveServerUpdate(model, carPresentation, 'car', 'j2');
    expect(update.selectedJobId).toBe('j2');
    expect(update.presentation.kind).toBe('verdict');
    if (update.presentation.kind === 'verdict') {
      expect(update.presentation.verdict.title.toLowerCase()).toContain('dryer');
    }
  });

  it('uses the server presentation for the requested job when the selection did not change', () => {
    const update = resolveServerUpdate(model, carPresentation, 'car', 'car');
    expect(update.selectedJobId).toBe('car');
    expect(update.presentation).toBe(carPresentation);
  });

  it('falls back to the requested job when the current selection no longer exists', () => {
    expect(resolveServerUpdate(model, carPresentation, 'car', 'deleted').selectedJobId).toBe('car');
  });

  it("follows the server's selection when no job was requested", () => {
    expect(resolveServerUpdate(model, carPresentation, null, 'j2').selectedJobId).toBe('car');
  });
});
