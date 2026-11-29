import type {
  SiteTariffsTimelineResponse,
  TariffPeriodDTO,
  TariffReviewPlanSnapshot,
  TariffSelectionPreviewResponse,
} from '@/lib/tariff-contract';
import type { TeslaSyncPreview } from '@/lib/tesla-tariff-sync-service';

/** Shared fixtures for the web rate plan editor's render tests. */

export const allDay = (buyRate: number, sellRate: number) => ({
  touName: 'OFF_PEAK' as const,
  fromHour: 0,
  fromMinute: 0,
  toHour: 24,
  toMinute: 0,
  buyRate,
  sellRate,
});

export const season = (buy: number, sell: number) => ({
  name: 'All Year',
  fromMonth: 1,
  toMonth: 12,
  weekdayPeriods: [allDay(buy, sell)],
  weekendPeriods: [allDay(buy, sell)],
});

export function period(overrides: Partial<TariffPeriodDTO>): TariffPeriodDTO {
  return {
    periodId: 1,
    tariffId: 1,
    name: 'Plan',
    version: 1,
    source: 'tesla',
    startSource: null,
    effectiveFrom: '2024-01-01',
    effectiveTo: null,
    isCurrentToday: false,
    updatedBy: null,
    seasons: [season(0.2, 0.05)],
    ...overrides,
  };
}

export function timeline(overrides: Partial<SiteTariffsTimelineResponse> = {}): SiteTariffsTimelineResponse {
  return {
    version: 2,
    siteId: 'site-1',
    timezone: 'America/Chicago',
    currency: 'USD',
    periods: [
      period({
        periodId: 3,
        name: 'EV-TOU-5',
        source: 'estimated',
        choiceKind: 'owner',
        selectionId: 41,
        updatedBy: { email: 'owner@example.com', isCurrentUser: true },
        verification: { verifiedAt: '2026-11-01T00:00:00Z', verifiedByEmail: 'partner@example.com', verifiedByCurrentUser: false },
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        isCurrentToday: true,
      }),
      period({ periodId: 2, name: 'Tesla TOU', choiceKind: 'automatic', effectiveFrom: '2024-01-01', effectiveTo: '2025-06-30' }),
    ],
    referencePeriods: [
      period({ periodId: 9, name: 'Standard Residential', source: 'estimated', choiceKind: 'automatic', seasons: [season(0.16, 0.03)], effectiveFrom: '2024-01-01', effectiveTo: '2025-12-31' }),
    ],
    estimates: {
      status: 'ready',
      utilityName: 'We Energies',
      teslaPlanOutOfDate: false,
      newerPlanName: null,
      newerPlanStart: null,
      newestRevisionStart: null,
      mayBeOutdated: false,
      historyGuide: null,
    },
    rateCountry: { countryCode: 'US', source: 'owner', updatedAt: null, eligibility: 'us' },
    battery: null,
    systemCosts: { siteInstalled: '2023-11-14', solar: null, powerwall: null },
    reattribution: null,
    holidayDates: [],
    teslaSync: {
      latestTariffId: 2,
      latestTariffName: 'Tesla TOU',
      latestUpdatedAt: '2025-01-01T00:00:00Z',
      activeManualUpdatedAt: '2026-01-02T00:00:00Z',
      differsFromActiveManual: true,
      syncAvailable: true,
      syncUnavailableReason: null,
      lastSync: { status: 'failed', at: '2026-11-20T15:00:00Z' },
    },
    ...overrides,
  };
}

export const snap = (name: string, source: TariffReviewPlanSnapshot['source']): TariffReviewPlanSnapshot => ({
  tariffId: 1,
  version: 1,
  periodId: null,
  selectionId: null,
  name,
  utilityName: null,
  source,
  choiceKind: 'owner',
  urdbLabel: null,
  revisionStart: source === 'estimated' ? '2024-06-01' : null,
  contentHash: null,
  exportRateProvenance: 'published',
  holidaysUseWeekendSchedule: true,
  seasons: [],
  approximationNotes: [],
  verification: null,
});

export const row = {
  fromHour: 16,
  fromMinute: 0,
  toHour: 21,
  toMinute: 0,
  before: { touName: 'ON_PEAK' as const, buyRate: 0.3, sellRate: 0.05 },
  after: { touName: 'ON_PEAK' as const, buyRate: 0.42, sellRate: 0.05 },
  buyRateDelta: 0.12,
  sellRateDelta: 0,
  buyRateChanged: true,
  sellRateChanged: false,
  rateChanged: true,
  periodNameChanged: false,
};

export const backfill: TariffSelectionPreviewResponse = {
  reviewHash: 'h1',
  siteId: 'site-1',
  scope: 'actual',
  effectiveFrom: '2024-03-01',
  effectiveTo: null,
  currency: 'USD',
  unit: 'kWh',
  timezone: 'America/Chicago',
  holidaysUseWeekendSchedule: true,
  recalculatesHistory: true,
  recalculatesFromHistoryStart: false,
  recalculationRange: { fromDate: '2024-03-01', toDate: null },
  affectsPowerwallPlan: false,
  candidatePlan: snap('EV-TOU-5', 'estimated'),
  affectedIntervals: [
    {
      effectiveFrom: '2024-03-01',
      effectiveTo: '2025-06-30',
      kind: 'replace',
      before: snap('Tesla TOU', 'tesla'),
      beforeIsFallback: false,
      after: snap('EV-TOU-5', 'estimated'),
      seasons: [
        {
          fromMonth: 6,
          fromDay: 1,
          toMonth: 9,
          toDay: 30,
          beforeSeasonName: 'Summer',
          afterSeasonName: 'Summer',
          weekdayRows: [row],
          weekendRows: [],
          hasBuyRateChanges: true,
          hasSellRateChanges: false,
          hasRateChanges: true,
          hasPeriodNameChanges: false,
        },
      ],
      hasBuyRateChanges: true,
      hasSellRateChanges: false,
      hasRateChanges: true,
      hasPeriodNameChanges: false,
      restoration: {
        status: 'preserves_tesla_original',
        original: { originalSelectionId: 5, tariffId: 2, name: 'Tesla TOU', version: 1, contentHash: null, effectiveFrom: '2024-01-01', effectiveTo: '2025-06-30' },
      },
    },
    {
      effectiveFrom: '2025-07-01',
      effectiveTo: '2025-12-31',
      kind: 'fill_gap',
      before: snap('Tesla TOU', 'tesla'),
      beforeIsFallback: true,
      after: snap('EV-TOU-5', 'estimated'),
      seasons: [],
      hasBuyRateChanges: true,
      hasSellRateChanges: false,
      hasRateChanges: true,
      hasPeriodNameChanges: false,
      restoration: { status: 'not_applicable' },
    },
    {
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      kind: 'replace',
      before: snap('My Plan', 'manual'),
      beforeIsFallback: false,
      after: snap('EV-TOU-5', 'estimated'),
      seasons: [],
      hasBuyRateChanges: false,
      hasSellRateChanges: false,
      hasRateChanges: false,
      hasPeriodNameChanges: false,
      restoration: { status: 'not_applicable' },
    },
  ],
  unchangedOutsidePeriods: [
    {
      effectiveFrom: '2024-01-01',
      effectiveTo: '2024-02-29',
      relation: 'before_range',
      wasTrimmed: true,
      originalEffectiveFrom: '2024-01-01',
      originalEffectiveTo: '2025-06-30',
      plan: snap('Tesla TOU', 'tesla'),
    },
  ],
  restoration: { preservedOriginals: [], restoredOriginals: [], unavailableRanges: [], canApplyRestoration: false },
  approximationNotes: [{ kind: 'tier_blended', message: 'Tiered prices are blended using your typical monthly use.' }],
  summary: { hasBuyRateChanges: true, hasSellRateChanges: false, hasRateChanges: true, hasPeriodNameChanges: false, fillsGap: true, replacesExistingPlan: true },
};

export const syncPreview: TeslaSyncPreview = {
  fingerprint: 'fp-1',
  current: { name: 'Tesla TOU', seasons: [season(0.2, 0.05)] },
  proposed: { name: 'EV-TOU-5', seasons: [season(0.25, 0.05)], source: 'estimated', selectionId: 41 },
  adjustments: [{ season: 'All Year', period: 'OFF_PEAK', side: 'sell', from: -0.01, to: 0, reason: 'negative_to_zero' }],
  problems: [],
  estimated: true,
};

