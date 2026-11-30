import { describe, expect, it } from 'vitest';
import type {
  TariffPeriodDTO,
  TariffSelectionPreviewResponse,
  TariffSelectionRequest,
} from './tariff-contract';
import {
  EMPTY_DATES,
  allDayManualDraft,
  addScheduleSlot,
  allDaySlot,
  canApplyReview,
  canVerifyAgainstBill,
  dateBounds,
  datesProblem,
  draftDates,
  fixedComparisonSeasons,
  hasMinuteBoundaries,
  latestOnly,
  manualDraftFromSeasons,
  parseFixedComparisonDraft,
  parseManualDraft,
  reviewReducer,
  seasonPeriods,
  sameRequest,
  timelineGaps,
  type ReviewState,
} from './rate-plan-editor';

const bounds = dateBounds('America/Chicago', new Date('2026-11-29T18:00:00Z'));

function period(from: string, to: string | null, extra: Partial<TariffPeriodDTO> = {}): TariffPeriodDTO {
  return {
    periodId: Number(from.replaceAll('-', '')),
    tariffId: 1,
    name: `Plan ${from}`,
    version: 1,
    source: 'tesla',
    startSource: null,
    effectiveFrom: from,
    effectiveTo: to,
    isCurrentToday: false,
    updatedBy: null,
    seasons: [],
    ...extra,
  };
}

function preview(overrides: Partial<TariffSelectionPreviewResponse> = {}): TariffSelectionPreviewResponse {
  return {
    reviewHash: 'hash-1',
    siteId: 'site-1',
    scope: 'actual',
    effectiveFrom: '2025-01-01',
    effectiveTo: null,
    currency: 'USD',
    unit: 'kWh',
    timezone: 'America/Chicago',
    holidaysUseWeekendSchedule: false,
    recalculatesHistory: true,
    recalculatesFromHistoryStart: false,
    recalculationRange: { fromDate: '2025-01-01', toDate: null },
    affectsPowerwallPlan: false,
    candidatePlan: null,
    affectedIntervals: [],
    unchangedOutsidePeriods: [],
    restoration: { preservedOriginals: [], restoredOriginals: [], unavailableRanges: [], canApplyRestoration: false },
    approximationNotes: [],
    summary: {
      hasBuyRateChanges: true,
      hasSellRateChanges: false,
      hasRateChanges: true,
      hasPeriodNameChanges: false,
      fillsGap: false,
      replacesExistingPlan: true,
    },
    ...overrides,
  };
}

const request: TariffSelectionRequest = {
  scope: 'actual',
  candidate: { kind: 'public', label: 'abc' },
  effectiveFrom: '2025-01-01',
  effectiveTo: null,
};

describe('effective dates', () => {
  it('uses the site calendar for today and the server bounds for the start', () => {
    // 18:00 UTC on Nov 29 is still Nov 29 in Chicago; an Auckland site is already on Nov 30.
    expect(bounds).toEqual({ min: '2015-01-01', today: '2026-11-29', maxStart: '2027-11-29' });
    expect(dateBounds('Pacific/Auckland', new Date('2026-11-29T18:00:00Z')).today).toBe('2026-11-30');
  });

  it('starts empty and needs a start and an explicit end choice', () => {
    expect(EMPTY_DATES).toEqual({ start: '', endChoice: 'unset', endDate: '' });
    expect(draftDates(EMPTY_DATES, bounds)).toBeNull();
    expect(datesProblem(EMPTY_DATES, bounds)).toBe('Choose a start date.');
    expect(datesProblem({ start: '2024-03-01', endChoice: 'unset', endDate: '' }, bounds)).toBe(
      'Choose an end date, or choose Ongoing.'
    );
    expect(datesProblem({ start: '2024-03-01', endChoice: 'date', endDate: '' }, bounds)).toBe(
      'Choose an end date, or choose Ongoing.'
    );
  });

  it('accepts a bounded backdated range and an ongoing range', () => {
    expect(draftDates({ start: '2023-01-01', endChoice: 'date', endDate: '2024-06-30' }, bounds)).toEqual({
      from: '2023-01-01',
      to: '2024-06-30',
    });
    expect(draftDates({ start: '2023-01-01', endChoice: 'ongoing', endDate: '2024-06-30' }, bounds)).toEqual({
      from: '2023-01-01',
      to: null,
    });
  });

  it('rejects an end before the start and starts outside the server bounds', () => {
    expect(datesProblem({ start: '2024-03-02', endChoice: 'date', endDate: '2024-03-01' }, bounds)).toBe(
      'The end date must be on or after the start date.'
    );
    expect(datesProblem({ start: '2014-12-31', endChoice: 'ongoing', endDate: '' }, bounds)).toBe(
      'Choose a start date from Jan 1, 2015 to Nov 29, 2027.'
    );
    expect(datesProblem({ start: '2027-11-30', endChoice: 'ongoing', endDate: '' }, bounds)).toBe(
      'Choose a start date from Jan 1, 2015 to Nov 29, 2027.'
    );
    expect(datesProblem({ start: '2024-02-30', endChoice: 'ongoing', endDate: '' }, bounds)).toBe('Choose a start date.');
  });
});

describe('manual rates', () => {
  const offPeak = (buyRate: number, sellRate: number, from = 0, to = 24) => ({
    touName: 'OFF_PEAK' as const, fromHour: from, fromMinute: 0, toHour: to, toMinute: 0, buyRate, sellRate,
  });

  it('prices each rate period once and applies it everywhere the schedule uses it', () => {
    const draft = allDayManualDraft();
    draft.name = '  Summer TOU ';
    draft.seasons[0].weekday = [
      { touName: 'OFF_PEAK', from: '00:00', to: '16:00' },
      { touName: 'ON_PEAK', from: '16:00', to: '21:00' },
      { touName: 'OFF_PEAK', from: '21:00', to: '00:00' },
    ];
    draft.seasons[0].rates = { ON_PEAK: { buy: '0.42', sell: '0.08' }, OFF_PEAK: { buy: '0.21', sell: '' } };
    expect(seasonPeriods(draft.seasons[0])).toEqual(['ON_PEAK', 'OFF_PEAK']);
    const parsed = parseManualDraft(draft);
    const offPeakWindows = [
      { touName: 'OFF_PEAK', fromHour: 0, fromMinute: 0, toHour: 16, toMinute: 0, buyRate: 0.21, sellRate: 0 },
      { touName: 'ON_PEAK', fromHour: 16, fromMinute: 0, toHour: 21, toMinute: 0, buyRate: 0.42, sellRate: 0.08 },
      { touName: 'OFF_PEAK', fromHour: 21, fromMinute: 0, toHour: 24, toMinute: 0, buyRate: 0.21, sellRate: 0 },
    ];
    // Weekends follow the weekday schedule until the owner gives them their own.
    expect(parsed).toEqual({
      ok: true,
      name: 'Summer TOU',
      seasons: [{ name: 'All Year', fromMonth: 1, toMonth: 12, weekdayPeriods: offPeakWindows, weekendPeriods: offPeakWindows }],
    });
  });

  it('adds a rate period by splitting the longest one, like iOS', () => {
    expect(addScheduleSlot([allDaySlot('OFF_PEAK')])).toEqual([
      { touName: 'OFF_PEAK', from: '00:00', to: '12:00' },
      { touName: 'ON_PEAK', from: '12:00', to: '00:00' },
    ]);
    expect(
      addScheduleSlot([
        { touName: 'OFF_PEAK', from: '21:00', to: '16:00' },
        { touName: 'ON_PEAK', from: '16:00', to: '21:00' },
      ])
    ).toEqual([
      { touName: 'OFF_PEAK', from: '21:00', to: '06:30' },
      { touName: 'PARTIAL_PEAK', from: '06:30', to: '16:00' },
      { touName: 'ON_PEAK', from: '16:00', to: '21:00' },
    ]);
  });

  it('uses a separate weekend schedule with the same season prices', () => {
    const draft = allDayManualDraft();
    draft.name = 'Plan';
    draft.seasons[0].weekday = [
      { touName: 'ON_PEAK', from: '16:00', to: '21:00' },
      { touName: 'OFF_PEAK', from: '21:00', to: '16:00' },
    ];
    draft.seasons[0].weekendSameAsWeekday = false;
    draft.seasons[0].weekend = [allDaySlot('OFF_PEAK')];
    draft.seasons[0].rates = { ON_PEAK: { buy: '0.42', sell: '0' }, OFF_PEAK: { buy: '0.21', sell: '0' } };
    const parsed = parseManualDraft(draft);
    expect(parsed.ok && parsed.seasons[0].weekendPeriods).toEqual([
      { touName: 'OFF_PEAK', fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0, buyRate: 0.21, sellRate: 0 },
    ]);
  });

  it('explains a missing name, price or time in owner words', () => {
    const draft = allDayManualDraft();
    expect(parseManualDraft(draft)).toEqual({ ok: false, problem: 'Enter a name for this rate plan.' });
    draft.name = 'Mine';
    expect(parseManualDraft(draft)).toEqual({ ok: false, problem: 'Enter the buy price for All Year, Off-Peak.' });
    draft.seasons[0].rates.OFF_PEAK = { buy: '0.2', sell: '-1' };
    expect(parseManualDraft(draft)).toEqual({ ok: false, problem: 'Enter a sell price of 0 or more for All Year, Off-Peak.' });
    draft.seasons[0].rates.OFF_PEAK = { buy: '0.2', sell: '0' };
    draft.seasons[0].weekday[0].from = '';
    expect(parseManualDraft(draft)).toEqual({ ok: false, problem: 'Choose start and end times for All Year weekdays, Off-Peak.' });
  });

  it('copies schedules and one price per period from an existing plan, but never its dates', () => {
    const draft = manualDraftFromSeasons('Tesla Plan', [
      {
        name: 'Summer',
        fromMonth: 6,
        toMonth: 9,
        weekdayPeriods: [
          { touName: 'ON_PEAK', fromHour: 16, fromMinute: 0, toHour: 21, toMinute: 0, buyRate: 0.4, sellRate: 0.05 },
          offPeak(0.2, 0.05, 21, 24),
          offPeak(0.2, 0.05, 0, 16),
        ],
        weekendPeriods: [offPeak(0.2, 0.05)],
      },
    ]);
    expect(draft).toEqual({
      name: 'Tesla Plan',
      seasons: [
        {
          name: 'Summer',
          fromMonth: 6,
          fromDay: '',
          toMonth: 9,
          toDay: '',
          weekday: [
            { touName: 'ON_PEAK', from: '16:00', to: '21:00' },
            { touName: 'OFF_PEAK', from: '21:00', to: '00:00' },
            { touName: 'OFF_PEAK', from: '00:00', to: '16:00' },
          ],
          weekend: [{ touName: 'OFF_PEAK', from: '00:00', to: '00:00' }],
          weekendSameAsWeekday: false,
          rates: { ON_PEAK: { buy: '0.4', sell: '0.05' }, OFF_PEAK: { buy: '0.2', sell: '0.05' } },
        },
      ],
    });
    expect(Object.keys(draft)).not.toContain('effectiveFrom');
  });

  it('rounds minute boundaries down to the half hour when copying, like iOS, and says so', () => {
    const seasons = [
      {
        name: 'All Year',
        fromMonth: 1,
        toMonth: 12,
        weekdayPeriods: [
          { touName: 'OFF_PEAK' as const, fromHour: 0, fromMinute: 0, toHour: 6, toMinute: 7, buyRate: 0.1, sellRate: 0 },
          { touName: 'ON_PEAK' as const, fromHour: 6, fromMinute: 7, toHour: 24, toMinute: 0, buyRate: 0.3, sellRate: 0 },
        ],
        weekendPeriods: [offPeak(0.1, 0)],
      },
    ];
    expect(hasMinuteBoundaries(seasons)).toBe(true);
    expect(hasMinuteBoundaries([{ ...seasons[0], weekdayPeriods: [offPeak(0.1, 0)] }])).toBe(false);
    const draft = manualDraftFromSeasons('Tesla', seasons);
    expect(draft.seasons[0].weekday).toEqual([
      { touName: 'OFF_PEAK', from: '00:00', to: '06:00' },
      { touName: 'ON_PEAK', from: '06:00', to: '00:00' },
    ]);
    const parsed = parseManualDraft(draft);
    expect(parsed.ok && parsed.seasons[0].weekdayPeriods.map(w => [w.toHour, w.toMinute])).toEqual([[6, 0], [24, 0]]);
  });

  it('keeps mid-month season boundaries when copying and sending a plan', () => {
    const draft = manualDraftFromSeasons('Split', [
      { name: 'Summer', fromMonth: 6, fromDay: 15, toMonth: 9, toDay: 14, weekdayPeriods: [offPeak(0.2, 0)], weekendPeriods: [offPeak(0.2, 0)] },
      { name: 'Winter', fromMonth: 9, fromDay: 15, toMonth: 6, toDay: 14, weekdayPeriods: [offPeak(0.2, 0)], weekendPeriods: [offPeak(0.2, 0)] },
    ]);
    expect(draft.seasons.map(s => [s.fromDay, s.toDay, s.weekendSameAsWeekday])).toEqual([['15', '14', true], ['15', '14', true]]);
    const parsed = parseManualDraft(draft);
    expect(parsed.ok && parsed.seasons.map(s => [s.fromMonth, s.fromDay, s.toMonth, s.toDay])).toEqual([
      [6, 15, 9, 14],
      [9, 15, 6, 14],
    ]);
  });

  it('sends whole months when no day is given and rejects a day the month lacks', () => {
    const draft = allDayManualDraft();
    draft.name = 'Plan';
    draft.seasons[0].rates.OFF_PEAK = { buy: '0.2', sell: '' };
    const parsed = parseManualDraft(draft);
    expect(parsed.ok && 'fromDay' in parsed.seasons[0]).toBe(false);
    draft.seasons[0].fromMonth = 2;
    draft.seasons[0].fromDay = '30';
    expect(parseManualDraft(draft)).toEqual({ ok: false, problem: 'Choose a start day from 1 to 29 for All Year.' });
  });

  it('builds a flat fixed comparison plan for every hour of the year', () => {
    expect(parseFixedComparisonDraft({ name: '', buy: '', sell: '' })).toEqual({
      ok: false,
      problem: 'Enter the price per kWh.',
    });
    expect(parseFixedComparisonDraft({ name: ' ', buy: '0.16', sell: '' })).toEqual({
      ok: true,
      name: 'Fixed comparison plan',
      seasons: fixedComparisonSeasons(0.16, 0),
    });
    expect(fixedComparisonSeasons(0.16, 0.03)).toEqual([
      {
        name: 'All Year',
        fromMonth: 1,
        toMonth: 12,
        weekdayPeriods: [{ touName: 'OFF_PEAK', fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0, buyRate: 0.16, sellRate: 0.03 }],
        weekendPeriods: [{ touName: 'OFF_PEAK', fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0, buyRate: 0.16, sellRate: 0.03 }],
      },
    ]);
  });
});

describe('timeline gaps', () => {
  it('finds missing dates between plans and after a plan that ended before today', () => {
    const periods = [period('2026-01-01', '2026-06-30'), period('2025-01-01', '2025-09-30'), period('2024-01-01', '2024-12-31')];
    expect(timelineGaps(periods, '2026-11-29')).toEqual([
      { from: '2026-07-01', to: null, afterPeriodId: null },
      { from: '2025-10-01', to: '2025-12-31', afterPeriodId: 20260101 },
    ]);
  });

  it('has no gaps for a continuous ongoing timeline and one open gap for an empty one', () => {
    expect(timelineGaps([period('2025-01-01', null), period('2024-01-01', '2024-12-31')], '2026-11-29')).toEqual([]);
    expect(timelineGaps([], '2026-11-29')).toEqual([{ from: null, to: null, afterPeriodId: null }]);
  });
});

describe('review reducer', () => {
  const loading: ReviewState = { phase: 'loading', request };
  const reviewing = reviewReducer(loading, { type: 'previewLoaded', request, preview: preview() });

  it('starts a review only from a preview of the request on screen', () => {
    expect(reviewing).toMatchObject({ phase: 'reviewing', acknowledged: false, verified: false, refreshed: false });
    const other = { ...request, effectiveTo: '2025-12-31' };
    expect(reviewReducer(loading, { type: 'previewLoaded', request: other, preview: preview() })).toBe(loading);
  });

  it('needs acknowledgement to apply and keeps bill verification separate and unchecked', () => {
    expect(canApplyReview(reviewing, request)).toBe(false);
    const acknowledged = reviewReducer(reviewing, { type: 'setAcknowledged', value: true });
    expect(canApplyReview(acknowledged, request)).toBe(true);
    expect(acknowledged).toMatchObject({ verified: false });
  });

  it('a stale apply shows the server comparison and asks for review again', () => {
    let state = reviewReducer(reviewing, { type: 'setAcknowledged', value: true });
    state = reviewReducer(state, { type: 'setVerified', value: true });
    state = reviewReducer(state, { type: 'applyStarted' });
    expect(state.phase).toBe('applying');
    const fresh = preview({ reviewHash: 'hash-2' });
    state = reviewReducer(state, { type: 'applyStale', preview: fresh });
    expect(state).toMatchObject({
      phase: 'reviewing',
      preview: fresh,
      acknowledged: false,
      verified: false,
      refreshed: true,
    });
    expect(canApplyReview(state, request)).toBe(false);
  });

  it('a failed apply keeps the review and shows the error', () => {
    let state = reviewReducer(reviewing, { type: 'setAcknowledged', value: true });
    state = reviewReducer(state, { type: 'applyStarted' });
    state = reviewReducer(state, { type: 'applyFailed', message: 'Unauthorized' });
    expect(state).toMatchObject({ phase: 'reviewing', applyError: 'Unauthorized', acknowledged: true });
  });

  it('editing the draft discards the review', () => {
    expect(reviewReducer(reviewing, { type: 'reset' })).toEqual({ phase: 'idle' });
  });

  it('a restoration applies only when a saved Tesla plan covers the dates', () => {
    const restore: TariffSelectionRequest = { ...request, candidate: { kind: 'restore_tesla', originalSelectionId: 7 } };
    const restoreLoading: ReviewState = { phase: 'loading', request: restore };
    const none = reviewReducer(reviewReducer(restoreLoading, { type: 'previewLoaded', request: restore, preview: preview() }), {
      type: 'setAcknowledged',
      value: true,
    });
    expect(canApplyReview(none, restore)).toBe(false);
    const withOriginal = reviewReducer(
      reviewReducer(restoreLoading, {
        type: 'previewLoaded',
        request: restore,
        preview: preview({ restoration: { preservedOriginals: [], restoredOriginals: [], unavailableRanges: [], canApplyRestoration: true } }),
      }),
      { type: 'setAcknowledged', value: true }
    );
    expect(canApplyReview(withOriginal, restore)).toBe(true);
  });

  it('a followed public fixed comparison plan has no bill verification', () => {
    expect(canVerifyAgainstBill(request)).toBe(true);
    expect(canVerifyAgainstBill({ ...request, scope: 'reference' })).toBe(false);
    expect(canVerifyAgainstBill({ ...request, scope: 'reference', effectiveTo: '2025-12-31' })).toBe(true);
  });

  it('compares requests by value', () => {
    expect(sameRequest(request, { ...request, candidate: { kind: 'public', label: 'abc' } })).toBe(true);
    expect(sameRequest(request, { ...request, candidate: { kind: 'public', label: 'xyz' } })).toBe(false);
  });
});

describe('latestOnly', () => {
  it('applies only the answer to the newest request, whichever finishes last', () => {
    const latest = latestOnly();
    const seen: string[] = [];
    const retryForA = latest.begin();
    const loadForB = latest.begin();
    loadForB(() => seen.push('B'));
    retryForA(() => seen.push('A'));
    expect(seen).toEqual(['B']);
  });

  it('drops every pending answer once cancelled', () => {
    const latest = latestOnly();
    const pending = latest.begin();
    latest.cancel();
    pending(() => {
      throw new Error('should not run');
    });
  });
});
