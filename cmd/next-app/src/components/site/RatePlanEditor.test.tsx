import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SiteTariffsTimelineResponse, TariffSelectionRequest } from '@/lib/tariff-contract';
import { createRatePlanClient } from '@/lib/rate-plan-client';
import type { ReviewState } from '@/lib/rate-plan-editor';
import { RatePlanChangeDialog } from './RatePlanChangeDialog';
import { RatePlanReviewPanel } from './RatePlanReviewPanel';
import { TariffList } from './TariffList';
import { TeslaSyncDialog, type TeslaSyncPhase } from './TeslaSyncDialog';
import { backfill, syncPreview, timeline } from './rate-plan-test-fixtures';

const NOW = new Date('2026-11-29T18:00:00Z');
const client = createRatePlanClient('site-1', vi.fn(async () => new Response('{}')));

function renderList(t: SiteTariffsTimelineResponse) {
  return renderToStaticMarkup(
    <TariffList timeline={t} onRefresh={vi.fn(async () => {})} refreshLoading={false} refreshStatus={null} client={client} now={NOW} />
  );
}

describe('Rates timeline actions', () => {
  it('offers Change Plan for both plans, Fill Gap for missing dates and restore for an override', () => {
    const html = renderList(timeline());
    expect(html).toContain('aria-label="Change Plan for your rate plan"');
    expect(html).toContain('aria-label="Change Plan for the fixed comparison plan"');
    // Rate plan gap: Jul 1 – Dec 31, 2025. Fixed comparison: nothing from Jan 1, 2026 on.
    expect(html).toContain('aria-label="Fill gap, Jul 1, 2025 – Dec 31, 2025"');
    expect(html).toContain('aria-label="Fill gap, From Jan 1, 2026, ongoing"');
    expect(html).toContain('Restore Original Tesla Rate Plan');
    expect(html).toContain('aria-label="Restore Original Tesla Rate Plan for EV-TOU-5"');
    expect(html).not.toContain('Restore Original Tesla Rate Plan for Tesla TOU');
  });

  it('keeps source, chooser and verification visible and separate', () => {
    const html = renderList(timeline());
    expect(html).toContain('From public utility rates');
    expect(html).toContain('From Tesla');
    expect(html).toContain('Chosen by you · Verified by partner@example.com');
    expect(html).toContain('Chosen automatically');
    expect(html).toContain('$0.16 / kWh · Export credit $0.03 / kWh');
    expect(html).not.toContain('Verified by you');
  });

  it('puts Sync to Tesla beside the mismatch notice with the last attempt, separate from saving', () => {
    const html = renderList(timeline());
    expect(html).toContain("Your custom plan is newer than Tesla&#x27;s");
    expect(html).toContain('Sync to Tesla');
    expect(html).toMatch(/Last Sync to Tesla didn&#x27;t finish · Nov 20/);
    expect(html).toContain('Saving a plan here changes PWUsage bills and savings only. Sync to Tesla sends it to your Powerwall separately.');
    expect(html).toContain('Check Tesla');

    const unavailable = renderList(timeline({ teslaSync: { ...timeline().teslaSync, syncAvailable: false, syncUnavailableReason: 'not_tou_capable' } }));
    expect(unavailable).not.toContain('>Sync to Tesla<');
  });

  it('shows repricing progress from the existing status', () => {
    const html = renderList(
      timeline({
        reattribution: {
          status: 'running',
          fromDate: '2025-01-01',
          toDate: null,
          totalDays: 300,
          processedDays: 120,
          updatedDays: 100,
          lastError: null,
          updatedAt: '2026-11-29T18:00:00Z',
        },
      })
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('Updating historical rates · 120 of 300 days');
  });

  it('offers to add a fixed comparison plan when there is none', () => {
    const html = renderList(timeline({ referencePeriods: [] }));
    expect(html).toContain('No fixed comparison yet');
    expect(html).toContain('aria-label="Fill gap"');
  });
});

function renderDialog(t: SiteTariffsTimelineResponse, intent: Parameters<typeof RatePlanChangeDialog>[0]['intent']) {
  return renderToStaticMarkup(
    <RatePlanChangeDialog timeline={t} intent={intent} client={client} now={NOW} onClose={vi.fn()} onApplied={vi.fn()} onTimelineUpdated={vi.fn()} />
  );
}

describe('Change Plan dialog', () => {
  it('starts with no dates and no end choice, within the server bounds', () => {
    const html = renderDialog(timeline(), { kind: 'change', scope: 'actual' });
    expect(html).toContain('Change Rate Plan');
    expect(html).toMatch(/type="date"[^>]*id="rate-plan-start" min="2015-01-01" max="2027-11-29" value=""/);
    expect(html).not.toMatch(/type="radio"[^>]*checked=""[^>]*>\s*Ongoing/);
    expect(html).toContain('Choose the dates first.');
    expect(html).toContain('You can choose a date in the past.');
    expect(html).toContain('America/Chicago');
  });

  it('offers the gap dates as an explicit choice, never as a default', () => {
    const html = renderDialog(timeline(), {
      kind: 'fill_gap',
      scope: 'actual',
      gap: { from: '2025-07-01', to: '2025-12-31', afterPeriodId: 3 },
    });
    expect(html).toContain('Fill Gap in Your Rate Plan');
    expect(html).toContain('Missing dates Jul 1, 2025 – Dec 31, 2025');
    expect(html).toContain('Use These Dates');
    expect(html).toMatch(/id="rate-plan-start"[^>]*value=""/);
  });

  it('asks for the country when it is unknown, and defaults to manual entry outside the US', () => {
    const unknown = renderDialog(timeline({ rateCountry: { countryCode: null, source: null, updatedAt: null, eligibility: 'unknown' } }), {
      kind: 'change',
      scope: 'actual',
    });
    expect(unknown).toContain('Choose your home’s country to see them.');
    expect(unknown).toContain('<option value="US">United States</option>');
    expect(unknown).toContain('Save Country');

    const outside = renderDialog(timeline({ rateCountry: { countryCode: 'CA', source: 'owner', updatedAt: null, eligibility: 'outside_us' } }), {
      kind: 'change',
      scope: 'actual',
    });
    expect(outside).toContain('Rate plan name');
    expect(outside).toContain('Start from EV-TOU-5');
  });

  it('enters a manual plan as season, then schedule, then one price per rate period', () => {
    const html = renderDialog(timeline({ rateCountry: { countryCode: 'CA', source: 'owner', updatedAt: null, eligibility: 'outside_us' } }), {
      kind: 'change',
      scope: 'actual',
    });
    const season = html.indexOf('>Season<');
    const schedule = html.indexOf('>Schedule<');
    const prices = html.indexOf('>Prices<');
    expect(season).toBeGreaterThan(-1);
    expect(schedule).toBeGreaterThan(season);
    expect(prices).toBeGreaterThan(schedule);
    expect(html).toMatch(/type="checkbox"[^>]*checked=""[^>]*\/>Weekends and holidays use the weekday schedule/);
    // The all-day Off-Peak default is priced once, not once per weekday and weekend row.
    expect(html.match(/aria-label="Off-Peak prices"/g)).toHaveLength(1);
    expect(html.match(/id="manual-season-0-price-OFF_PEAK-buy"/g)).toHaveLength(1);
    expect(html).not.toContain('Weekends and holidays rate period 1');
  });

  it('searches for a utility when a US site has none', () => {
    const html = renderDialog(timeline({ estimates: { ...timeline().estimates!, utilityName: null } }), { kind: 'change', scope: 'actual' });
    expect(html).toContain('Find your electric utility');
  });

  it('labels the fixed comparison change and its flat-rate entry', () => {
    const html = renderDialog(timeline({ rateCountry: { countryCode: 'CA', source: 'owner', updatedAt: null, eligibility: 'outside_us' } }), {
      kind: 'change',
      scope: 'reference',
    });
    expect(html).toContain('Change Fixed Comparison Plan');
    expect(html).toContain('It never changes the plan for your energy.');
    expect(html).toContain('Price per kWh (USD)');
    expect(html).toContain('Export credit per kWh (USD)');
  });

  it('restores with the same dates and review flow, and says the Powerwall is untouched', () => {
    const html = renderDialog(timeline(), { kind: 'restore', period: timeline().periods[0] });
    expect(html).toContain('Restore Tesla Plan');
    expect(html).toContain('Puts back the Tesla plan that EV-TOU-5 replaced, for the dates you choose. Your Powerwall isn’t changed.');
    expect(html).toContain('EV-TOU-5 covers From Jan 1, 2026, ongoing');
    expect(html).toContain('Review Change');
    expect(html).not.toContain('Public utility plan');
  });
});

const request: TariffSelectionRequest = {
  scope: 'actual',
  candidate: { kind: 'public', label: 'abc' },
  effectiveFrom: '2024-03-01',
  effectiveTo: null,
};

function renderReview(review: Extract<ReviewState, { phase: 'reviewing' | 'applying' }>, req = request) {
  return renderToStaticMarkup(<RatePlanReviewPanel review={review} request={req} dispatch={vi.fn()} onApply={vi.fn()} onEdit={vi.fn()} />);
}

const reviewing = { phase: 'reviewing' as const, request, preview: backfill, acknowledged: false, verified: false, refreshed: false, applyError: null };

describe('Review panel', () => {
  it('compares every affected interval of a multi-interval backfill', () => {
    const html = renderReview(reviewing);
    expect(html).toContain('From Mar 1, 2024, ongoing');
    expect(html).toContain('Your rate plan');
    expect(html).toContain('Published rates since Jun 1, 2024');
    expect(html).toContain('Mar 1, 2024 – Jun 30, 2025');
    expect(html).toContain('Replaces Tesla TOU');
    expect(html).toContain('Jul 1, 2025 – Dec 31, 2025');
    expect(html).toContain('Adds a plan where there was none');
    expect(html).toContain('These dates have no plan of their own, so bills use Tesla TOU for them now.');
    expect(html).toContain('Replaces My Plan');
    expect(html).toContain('Rates and time periods are the same.');
    expect(html).toContain('Tesla TOU from Tesla is kept, so you can restore it later.');
    expect(html).toContain('Stays the Same');
    expect(html).toContain('Jan 1, 2024 – Feb 29, 2024');
  });

  it('shows before-and-after names, sources, seasonal usage and production rates', () => {
    const html = renderReview(reviewing);
    expect(html).toContain('>Before<');
    expect(html).toContain('>After<');
    expect(html).toContain('From public utility rates');
    expect(html).toContain('Entered by you');
    expect(html).toContain('Summer · Jun 1 – Sep 30');
    expect(html).toContain('Weekdays');
    expect(html).toContain('Usage rate');
    expect(html).toContain('Production rate');
    expect(html).toContain('4:00 PM – 9:00 PM');
    expect(html).toContain('Peak $0.30 → Peak $0.42');
    expect(html).toContain('Peak $0.05');
    expect(html).toContain('Holidays use the weekend schedule.');
    expect(html).toContain('Tiered prices are blended using your typical monthly use.');
    expect(html).toContain('Bills and savings estimates from Mar 1, 2024 will be recalculated in the background.');
    expect(html).toContain('Your Powerwall will continue using the plan saved in Tesla.');
  });

  it('needs acknowledgement, keeps bill verification separate and unchecked, and applies in PWUsage only', () => {
    const html = renderReview(reviewing);
    expect(html).toContain('I reviewed these changes');
    expect(html).toContain('I checked these details against my utility bill');
    expect(html).not.toMatch(/type="checkbox"[^>]*checked=""/);
    expect(html).toMatch(/aria-disabled="true"[^>]*>Apply Change</);
    expect(html).toContain('Applying saves this change in PWUsage only.');

    const acknowledged = renderReview({ ...reviewing, acknowledged: true });
    expect(acknowledged).not.toMatch(/aria-disabled="true"[^>]*>Apply Change</);
  });

  it('after a stale apply, shows the refreshed notice and requires review again', () => {
    const html = renderReview({ ...reviewing, refreshed: true });
    expect(html).toContain('Your rate plans changed since you opened this review. Check the updated comparison before applying it.');
    expect(html).toMatch(/aria-disabled="true"[^>]*>Apply Change</);
  });

  it('keeps the review and shows a permission error from apply', () => {
    const html = renderReview({ ...reviewing, acknowledged: true, applyError: 'You no longer have access to this home. Sign in again to make changes.' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('You no longer have access to this home.');
  });

  it('describes a fixed comparison change without the Powerwall warning', () => {
    const ref = { ...request, scope: 'reference' as const, effectiveTo: '2025-12-31' };
    const html = renderReview({ ...reviewing, request: ref, preview: { ...backfill, scope: 'reference', effectiveTo: '2025-12-31' } }, ref);
    expect(html).toContain('Fixed comparison plan');
    expect(html).toContain('This changes only the fixed comparison plan used for savings.');
    expect(html).not.toContain('Your Powerwall will continue using the plan saved in Tesla.');
  });

  it('a restoration with no saved Tesla plan cannot apply', () => {
    const restore = { ...request, candidate: { kind: 'restore_tesla' as const, originalSelectionId: 41 } };
    const html = renderReview({ ...reviewing, request: restore, acknowledged: true }, restore);
    expect(html).toContain('There’s no saved Tesla plan to restore for these dates.');
    expect(html).toMatch(/aria-disabled="true"[^>]*>Apply Change</);
  });
});

function renderSync(initial: TeslaSyncPhase) {
  return renderToStaticMarkup(<TeslaSyncDialog client={client} currency="USD" onClose={vi.fn()} onTimeline={vi.fn()} initial={initial} />);
}

describe('Sync to Tesla dialog', () => {
  it('previews Tesla now beside what PWUsage will send and needs explicit confirmation', () => {
    const html = renderSync({ phase: 'review', preview: syncPreview, notice: null });
    expect(html).toContain('Tesla now');
    expect(html).toContain('PWUsage will send');
    expect(html).toContain('Buy $0.25 · Sell $0.05');
    expect(html).toContain('Tesla will store Off-Peak export as $0.00 (negative prices become zero).');
    expect(html).toContain('These rates are estimated from public utility rates. Tesla will use them as shown.');
    expect(html).toContain('Your Powerwall will start scheduling against these prices.');
    expect(html).toContain('Change my Powerwall’s rate plan to the plan PWUsage will send');
    expect(html).toMatch(/aria-disabled="true"[^>]*>Sync to Tesla</);
  });

  it('shows a moved mid-month season boundary', () => {
    const summer = { ...syncPreview.proposed.seasons[0], name: 'Summer', fromMonth: 6, fromDay: 15, toMonth: 9, toDay: 30 };
    const html = renderSync({
      phase: 'review',
      preview: {
        ...syncPreview,
        current: { ...syncPreview.current, seasons: [{ ...summer, fromDay: 10 }] },
        proposed: { ...syncPreview.proposed, seasons: [summer] },
      },
      notice: null,
    });
    expect(html).toContain('Summer · Jun 10 – Sep 30');
    expect(html).toContain('Summer · Jun 15 – Sep 30');
  });

  it('blocks sending when the plan has problems Tesla cannot store', () => {
    const html = renderSync({
      phase: 'review',
      preview: { ...syncPreview, problems: [{ code: 'hour_gap', message: 'Weekdays miss 2:00 AM – 3:00 AM.' }] },
      notice: null,
    });
    expect(html).toContain('Fix these before syncing');
    expect(html).toContain('Weekdays miss 2:00 AM – 3:00 AM.');
    expect(html).not.toContain('>Sync to Tesla</button>');
  });

  it('shows a refreshed review after a conflict', () => {
    const html = renderSync({ phase: 'review', preview: syncPreview, notice: 'Tesla or your rate plan changed since you reviewed it. Review the plan again before syncing.' });
    expect(html).toContain('Review the plan again before syncing.');
  });

  it.each([
    ['confirmed', undefined, 'Tesla now has this plan.', 'status'],
    ['unconfirmed', undefined, "Sent to Tesla. It hasn&#x27;t confirmed yet; PWUsage will check again.", 'status'],
    ['failed', "Sync to Tesla didn't finish. Try again in a moment.", 'Sync to Tesla didn&#x27;t finish. Try again in a moment.', 'alert'],
  ])('reports the %s outcome', (outcome, message, text, role) => {
    const html = renderSync({ phase: 'finished', result: { outcome: outcome as 'confirmed', message } });
    expect(html).toContain(text);
    expect(html).toContain(`role="${role}"`);
  });

  it('explains an unavailable sync and offers to reconnect Tesla when needed', () => {
    const html = renderSync({ phase: 'unavailable', reason: 'needs_reauth', message: 'Reconnect Tesla to sync this plan.' });
    expect(html).toContain('Reconnect Tesla to sync this plan.');
    expect(html).toContain('href="/login"');
    const same = renderSync({ phase: 'unavailable', reason: 'no_difference', message: 'Tesla already has this plan.' });
    expect(same).toContain('Tesla already has this plan.');
    expect(same).not.toContain('href="/login"');
  });
});
