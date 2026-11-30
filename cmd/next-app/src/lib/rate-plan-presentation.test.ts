import { describe, expect, it } from 'vitest';
import type {
  PublicUtilityPlanDTO,
  SiteTariffsTimelineResponse,
  TariffPeriodDTO,
  TariffReviewAffectedInterval,
  TariffReviewPlanSnapshot,
  TariffSelectionPreviewResponse,
} from './tariff-contract';
import {
  canRestoreTesla,
  chooserLabel,
  fallbackNote,
  fixedPublicPlans,
  intervalHeadline,
  keepsPlanLine,
  lastTeslaSyncLabel,
  offersTeslaSyncAfterApplying,
  publicPlanAvailability,
  rangeLabel,
  rateChange,
  recalculationNote,
  restorationNote,
  seasonDateLabel,
  seasonLabel,
  sourceLabel,
  teslaAdjustmentLine,
  teslaSendingStatus,
  teslaSyncResultMessage,
  timeLabel,
  verificationLabel,
} from './rate-plan-presentation';

const snapshot = (name: string): TariffReviewPlanSnapshot => ({
  tariffId: 1,
  version: 1,
  periodId: 1,
  selectionId: null,
  name,
  utilityName: null,
  source: 'tesla',
  choiceKind: 'automatic',
  urdbLabel: null,
  revisionStart: null,
  contentHash: null,
  exportRateProvenance: 'tesla',
  holidaysUseWeekendSchedule: false,
  seasons: [],
  approximationNotes: [],
  verification: null,
});

const interval = (overrides: Partial<TariffReviewAffectedInterval>): TariffReviewAffectedInterval => ({
  effectiveFrom: '2025-01-01',
  effectiveTo: '2025-06-30',
  kind: 'replace',
  before: snapshot('Tesla TOU'),
  beforeIsFallback: false,
  after: snapshot('EV-TOU-5'),
  seasons: [],
  hasBuyRateChanges: true,
  hasSellRateChanges: false,
  hasRateChanges: true,
  hasPeriodNameChanges: false,
  restoration: { status: 'not_applicable' },
  ...overrides,
});

const timeline = (overrides: Partial<SiteTariffsTimelineResponse> = {}): SiteTariffsTimelineResponse => ({
  version: 2,
  siteId: 's',
  timezone: 'America/Chicago',
  currency: 'USD',
  periods: [],
  referencePeriods: [],
  estimates: null,
  battery: null,
  systemCosts: { siteInstalled: '2023-01-01', solar: null, powerwall: null },
  reattribution: null,
  holidayDates: [],
  teslaSync: {
    latestTariffId: null,
    latestTariffName: null,
    latestUpdatedAt: null,
    differsFromActiveManual: false,
    syncAvailable: true,
    syncUnavailableReason: null,
    lastSync: null,
  },
  ...overrides,
});

describe('source, chooser and verification', () => {
  it('uses the approved source labels, separate from who chose and who verified', () => {
    expect(sourceLabel('tesla')).toBe('From Tesla');
    expect(sourceLabel('estimated')).toBe('From public utility rates');
    expect(sourceLabel('manual')).toBe('Entered by you');
    expect(sourceLabel('manual', 'ai_handoff')).toBe('Imported with AI assistant');
    expect(chooserLabel('automatic', null)).toBe('Chosen automatically');
    expect(chooserLabel('owner', { email: 'a@example.com', isCurrentUser: true })).toBe('Chosen by you');
    expect(chooserLabel('owner', { email: 'b@example.com', isCurrentUser: false })).toBe('Chosen by b@example.com');
    expect(chooserLabel(undefined, null)).toBeNull();
  });

  it("never shows someone else's verification as the viewer's own", () => {
    expect(verificationLabel({ verifiedAt: 'x', verifiedByEmail: 'b@example.com', verifiedByCurrentUser: false })).toBe(
      'Verified by b@example.com'
    );
    expect(verificationLabel({ verifiedAt: 'x', verifiedByEmail: null, verifiedByCurrentUser: false })).toBe(
      'Verified by a household member'
    );
    expect(verificationLabel({ verifiedAt: 'x', verifiedByEmail: null, verifiedByCurrentUser: true })).toBe('Verified by you');
    expect(verificationLabel(null)).toBeNull();
  });
});

describe('eligibility and restore', () => {
  it('offers public plans only for a US site with a utility, and asks for the country when unknown', () => {
    const us = { countryCode: 'US', source: 'owner' as const, updatedAt: null, eligibility: 'us' as const };
    const estimates = {
      status: 'ready' as const,
      utilityName: 'We Energies',
      teslaPlanOutOfDate: false,
      newerPlanName: null,
      newerPlanStart: null,
      newestRevisionStart: null,
      mayBeOutdated: false,
      historyGuide: null,
    };
    expect(publicPlanAvailability(timeline({ rateCountry: us, estimates }))).toEqual({ kind: 'available', utilityName: 'We Energies' });
    expect(publicPlanAvailability(timeline({ rateCountry: us, estimates: { ...estimates, utilityName: null } }))).toEqual({
      kind: 'needs_utility',
    });
    expect(publicPlanAvailability(timeline({ rateCountry: { ...us, countryCode: null, eligibility: 'unknown' }, estimates }))).toEqual({
      kind: 'needs_country',
    });
    expect(publicPlanAvailability(timeline())).toEqual({ kind: 'needs_country' });
    expect(publicPlanAvailability(timeline({ rateCountry: { ...us, countryCode: 'CA', eligibility: 'outside_us' }, estimates }))).toEqual({
      kind: 'outside_us',
    });
  });

  it('restores only an owner override with a saved selection', () => {
    const override = { periodId: 3, source: 'estimated', choiceKind: 'owner', selectionId: 9 } as TariffPeriodDTO;
    const t = timeline({ periods: [override] });
    expect(canRestoreTesla(override, t)).toBe(true);
    expect(canRestoreTesla({ ...override, source: 'tesla' }, timeline({ periods: [{ ...override, source: 'tesla' }] }))).toBe(false);
    expect(canRestoreTesla({ ...override, choiceKind: 'automatic' }, t)).toBe(false);
    expect(canRestoreTesla({ ...override, selectionId: null }, t)).toBe(false);
    expect(canRestoreTesla(override, timeline({ referencePeriods: [override] }))).toBe(false);
  });

  it('lists fixed public plans, standard first, for the fixed comparison plan', () => {
    const plan = (name: string, kind: 'fixed' | 'time_of_use', isDefault: boolean) => ({ name, kind, isDefault }) as PublicUtilityPlanDTO;
    expect(fixedPublicPlans([plan('A', 'fixed', false), plan('TOU', 'time_of_use', true), plan('Std', 'fixed', true)]).map(p => p.name)).toEqual([
      'Std',
      'A',
    ]);
  });
});

describe('review copy', () => {
  it('labels dates on the site calendar, including ongoing ranges', () => {
    expect(rangeLabel('2025-01-01', null)).toBe('From Jan 1, 2025, ongoing');
    expect(rangeLabel('2025-01-01', '2025-01-01')).toBe('Jan 1, 2025');
    expect(rangeLabel('2025-01-01', '2025-06-30')).toBe('Jan 1, 2025 – Jun 30, 2025');
  });

  it('says what each interval does', () => {
    expect(intervalHeadline(interval({}))).toBe('Replaces Tesla TOU');
    expect(intervalHeadline(interval({ kind: 'fill_gap', before: null }))).toBe('Adds a plan where there was none');
    expect(intervalHeadline(interval({ kind: 'restore' }))).toBe('Restores the saved Tesla plan');
    expect(intervalHeadline(interval({ kind: 'restore_unavailable' }))).toBe('No saved Tesla plan for these dates');
    expect(intervalHeadline(interval({ after: null }))).toBe('No fixed comparison plan for these dates');
    expect(keepsPlanLine(interval({ kind: 'restore_unavailable' }))).toBe('Tesla TOU stays for these dates.');
    expect(fallbackNote(interval({ kind: 'fill_gap', beforeIsFallback: true }))).toBe(
      'These dates have no plan of their own, so bills use Tesla TOU for them now.'
    );
    expect(
      restorationNote({
        status: 'preserves_tesla_original',
        original: { originalSelectionId: 1, tariffId: 1, name: 'Tesla TOU', version: 1, contentHash: null, effectiveFrom: '2025-01-01', effectiveTo: null },
      })
    ).toBe('Tesla TOU from Tesla is kept, so you can restore it later.');
  });

  it('describes repricing from the server range', () => {
    const preview = { recalculatesHistory: true, recalculatesFromHistoryStart: false, recalculationRange: { fromDate: '2024-03-01', toDate: null } } as TariffSelectionPreviewResponse;
    expect(recalculationNote(preview)).toBe('Bills and savings estimates from Mar 1, 2024 will be recalculated in the background.');
    expect(recalculationNote({ ...preview, recalculatesFromHistoryStart: true })).toBe(
      'All past bills and savings estimates will be recalculated in the background.'
    );
    expect(recalculationNote({ ...preview, recalculatesHistory: false })).toBe('No past bills or savings change.');
  });

  it('shows exact times, seasons and before and after rates', () => {
    expect(timeLabel({ fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0 })).toBe('All day');
    expect(timeLabel({ fromHour: 6, fromMinute: 7, toHour: 16, toMinute: 0 })).toBe('6:07 AM – 4:00 PM');
    expect(
      seasonLabel({
        fromMonth: 6,
        fromDay: 1,
        toMonth: 9,
        toDay: 30,
        beforeSeasonName: 'Summer',
        afterSeasonName: 'Peak Season',
        weekdayRows: [],
        weekendRows: [],
        hasBuyRateChanges: false,
        hasSellRateChanges: false,
        hasRateChanges: false,
        hasPeriodNameChanges: false,
      })
    ).toBe('Summer → Peak Season · Jun 1 – Sep 30');
    expect(rateChange({ touName: 'ON_PEAK', buyRate: 0.3, sellRate: 0.05 }, { touName: 'OFF_PEAK', buyRate: 0.12, sellRate: 0.05 }, 'buyRate', 'USD')).toBe(
      'Peak $0.30 → Off-Peak $0.12'
    );
    expect(rateChange(null, { touName: 'OFF_PEAK', buyRate: 0.12, sellRate: 0.05 }, 'sellRate', 'USD')).toBe('None → Off-Peak $0.05');
  });
});

describe('season dates', () => {
  it('shows whole months plainly and mid-month boundaries with their days', () => {
    expect(seasonDateLabel({ fromMonth: 1, toMonth: 12 })).toBe('Jan – Dec');
    expect(seasonDateLabel({ fromMonth: 6, fromDay: 1, toMonth: 9, toDay: 30 })).toBe('Jun – Sep');
    expect(seasonDateLabel({ fromMonth: 6, fromDay: 10, toMonth: 9, toDay: 30 })).toBe('Jun 10 – Sep 30');
    expect(seasonDateLabel({ fromMonth: 10, fromDay: 1, toMonth: 6, toDay: 9 })).toBe('Oct 1 – Jun 9');
  });
});

describe('Sync to Tesla copy', () => {
  it('describes each outcome without implying a change that did not happen', () => {
    expect(teslaSyncResultMessage('confirmed')).toBe('Tesla now has this plan.');
    expect(teslaSyncResultMessage('unconfirmed')).toBe("Sent to Tesla. It hasn't confirmed yet; PWUsage will check again.");
    expect(teslaSyncResultMessage('failed', "Sync to Tesla didn't finish. Try again in a moment.")).toBe(
      "Sync to Tesla didn't finish. Try again in a moment."
    );
    expect(teslaSyncResultMessage('failed')).toBe("Couldn't reach Tesla. Nothing changed on your Powerwall.");
    expect(teslaSyncResultMessage('rejected', 'Invalid tariff.')).toBe(
      "Tesla didn't accept this plan: Invalid tariff. Nothing changed on your Powerwall."
    );
  });

  it('explains rates Tesla stores differently and the wait for confirmation', () => {
    expect(teslaAdjustmentLine({ period: 'ON_PEAK', side: 'buy', to: 0.25, reason: 'raised_to_sell' }, 'USD')).toBe(
      'Tesla will store Peak buy as $0.25 (raised to match the $0.25 export rate).'
    );
    expect(teslaAdjustmentLine({ period: 'OFF_PEAK', side: 'sell', to: 0, reason: 'negative_to_zero' }, 'USD')).toBe(
      'Tesla will store Off-Peak export as $0.00 (negative prices become zero).'
    );
    expect(teslaSendingStatus(1)).toBe('Sending your plan to Tesla…');
    expect(teslaSendingStatus(5)).toBe('Waiting for Tesla to confirm. This can take up to 20 seconds.');
  });

  it('summarizes the last attempt beside the mismatch notice', () => {
    expect(lastTeslaSyncLabel(null)).toBeNull();
    expect(lastTeslaSyncLabel({ status: 'unconfirmed', at: '2026-11-20T15:00:00Z' })).toMatch(/^Last Sync to Tesla not confirmed yet · sent Nov 20/);
    expect(lastTeslaSyncLabel({ status: 'failed', at: '2026-11-20T15:00:00Z' })).toMatch(/^Last Sync to Tesla didn't finish · Nov 20/);
  });

  it('offers Sync to Tesla after saving only a change to the plan for today', () => {
    const t = timeline();
    const base = { candidate: { kind: 'public' as const, label: 'x' }, effectiveTo: null };
    expect(offersTeslaSyncAfterApplying({ ...base, scope: 'actual', effectiveFrom: '2025-01-01' }, t, '2026-11-29')).toBe(true);
    expect(offersTeslaSyncAfterApplying({ ...base, scope: 'reference', effectiveFrom: '2025-01-01' }, t, '2026-11-29')).toBe(false);
    expect(offersTeslaSyncAfterApplying({ ...base, scope: 'actual', effectiveFrom: '2025-01-01', effectiveTo: '2025-12-31' }, t, '2026-11-29')).toBe(false);
    expect(offersTeslaSyncAfterApplying({ ...base, scope: 'actual', effectiveFrom: '2026-12-01' }, t, '2026-11-29')).toBe(false);
    expect(
      offersTeslaSyncAfterApplying(
        { ...base, scope: 'actual', effectiveFrom: '2025-01-01' },
        timeline({ teslaSync: { ...t.teslaSync, syncAvailable: false } }),
        '2026-11-29'
      )
    ).toBe(false);
  });
});
