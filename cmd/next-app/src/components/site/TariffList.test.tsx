import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SiteTariffsTimelineResponse } from '@/lib/tariff-contract';
import { AiRatePlanHandoffModal, renderScopePreviewSection } from './AiRatePlanHandoffModal';
import { TariffList, teslaDivergenceCopy } from './TariffList';

const baseTimeline: SiteTariffsTimelineResponse = {
  version: 2,
  siteId: 'site-1',
  timezone: 'America/Chicago',
  currency: 'USD',
  referencePeriods: [],
  estimates: null,
  battery: null,
  systemCosts: { siteInstalled: '2023-11-14', solar: null, powerwall: null },
  periods: [
    {
      periodId: 2,
      tariffId: 20,
      name: 'We Energies Time-of-Use',
      version: 2,
      source: 'manual',
      startSource: null,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      isCurrentToday: true,
      updatedBy: { email: 'alice@example.com', isCurrentUser: true },
      seasons: [
        {
          name: 'All Year',
          fromMonth: 1,
          toMonth: 12,
          weekdayPeriods: [
            {
              touName: 'ON_PEAK',
              fromHour: 9,
              fromMinute: 0,
              toHour: 21,
              toMinute: 0,
              buyRate: 0.30335,
              sellRate: 0.04906,
            },
            {
              touName: 'OFF_PEAK',
              fromHour: 21,
              fromMinute: 0,
              toHour: 9,
              toMinute: 0,
              buyRate: 0.1,
              sellRate: 0.0329,
            },
          ],
          weekendPeriods: [
            {
              touName: 'OFF_PEAK',
              fromHour: 0,
              fromMinute: 0,
              toHour: 24,
              toMinute: 0,
              buyRate: 0.1,
              sellRate: 0.0329,
            },
          ],
        },
      ],
    },
    {
      periodId: 1,
      tariffId: 10,
      name: 'We Energies Prior',
      version: 1,
      source: 'tesla',
      startSource: null,
      effectiveFrom: '2025-01-01',
      effectiveTo: '2025-09-30',
      isCurrentToday: false,
      updatedBy: { email: 'bob@example.com', isCurrentUser: false },
      seasons: [
        {
          name: 'All Year',
          fromMonth: 1,
          toMonth: 12,
          weekdayPeriods: [
            {
              touName: 'OFF_PEAK',
              fromHour: 0,
              fromMinute: 0,
              toHour: 24,
              toMinute: 0,
              buyRate: 0.15,
              sellRate: 0.02,
            },
          ],
          weekendPeriods: [
            {
              touName: 'OFF_PEAK',
              fromHour: 0,
              fromMinute: 0,
              toHour: 24,
              toMinute: 0,
              buyRate: 0.15,
              sellRate: 0.02,
            },
          ],
        },
      ],
    },
  ],
  reattribution: null,
  holidayDates: [],
  teslaSync: {
    latestTariffId: 10,
    latestTariffName: 'We Energies Prior',
    latestUpdatedAt: '2025-01-01T00:00:00Z',
    differsFromActiveManual: false, syncAvailable: false, syncUnavailableReason: null, lastSync: null,
  },
};

function renderTimeline(timeline: SiteTariffsTimelineResponse | null = baseTimeline) {
  return renderToStaticMarkup(
    <TariffList
      timeline={timeline}
      onRefresh={vi.fn(async () => {})}
      refreshLoading={false}
      refreshStatus={null}
      onRetryReattribution={vi.fn(async () => {})}
      retryLoading={false}
    />
  );
}

describe('TariffList v2 timeline', () => {
  it('renders active and historical spans with badges, middle-dot author attribution, gap rows, and 5-decimal precision', () => {
    const html = renderTimeline();

    expect(html).toContain('Active today');
    expect(html).toContain('Entered by you');
    expect(html).toContain('From Tesla');
    expect(html).toContain('Edited by you');
    expect(html).toContain('Edited by bob@example.com');
    expect(html).toContain('·');

    // Gap between 2025-09-30 and 2026-01-01 -> Oct 1, 2025 – Dec 31, 2025
    expect(html).toContain('Oct 1, 2025 – Dec 31, 2025 · Uses nearest prior plan');

    // Dynamic 2..5 decimal formatting without truncating to 4 decimals
    expect(html).toContain('$0.30335');
    expect(html).toContain('$0.04906');
    expect(html).toContain('$0.10');
    expect(html).toContain('Buy');
    expect(html).toContain('Sell');
    expect(html).toContain('Rate Plan');
    expect(html).toContain('Rate Period');
  });

  it('shows reattribution running and failed retry banners plus Tesla divergence notice', () => {
    const runningHtml = renderTimeline({
      ...baseTimeline,
      reattribution: {
        status: 'running',
        fromDate: '2026-01-01',
        toDate: null,
        totalDays: 120,
        processedDays: 45,
        updatedDays: 40,
        lastError: null,
        updatedAt: '2026-06-01T00:00:00Z',
      },
      teslaSync: {
        ...baseTimeline.teslaSync,
        differsFromActiveManual: true, syncAvailable: false, syncUnavailableReason: null, lastSync: null,
      },
    });
    expect(runningHtml).toContain('Updating historical rates · 45 of 120 days');
    expect(runningHtml).toContain('Your custom plan stays active');

    const failedHtml = renderTimeline({
      ...baseTimeline,
      reattribution: {
        status: 'failed',
        fromDate: '2026-01-01',
        toDate: null,
        totalDays: 120,
        processedDays: 45,
        updatedDays: 40,
        lastError: 'PoolTimeout',
        updatedAt: '2026-06-01T00:00:00Z',
      },
    });
    expect(failedHtml).toContain('Could not finish updating history');
    expect(failedHtml).toContain('Retry');
  });

  it('edits on the web instead of sending owners to iOS, with zero forbidden tariff or TOU terms', () => {
    const html = renderTimeline();
    expect(html).not.toContain('iOS');
    expect(html).toContain('Change Plan');
    expect(html.toLowerCase()).not.toContain('tariff');
    expect(html).not.toMatch(/\bTOU\b/i);

    const emptyHtml = renderTimeline({ ...baseTimeline, periods: [] });
    expect(emptyHtml.toLowerCase()).not.toContain('tariff');
    expect(emptyHtml).not.toMatch(/\bTOU\b/i);
  });

  it('renders Check with Your AI Assistant button and modal export view', () => {
    const html = renderTimeline();
    expect(html).toContain('Check with Your AI Assistant');

    const modalHtml = renderToStaticMarkup(
      <AiRatePlanHandoffModal
        timeline={baseTimeline}
        isOpen={true}
        onClose={vi.fn()}
        onApplied={vi.fn()}
      />
    );
    expect(modalHtml).toContain('Check with Your AI Assistant');
    expect(modalHtml).toContain('You can also attach a PDF or photo of your utility bill');
    expect(modalHtml).toContain('pwusage-rate-plan-handoff/v1');

    const aiImportedHtml = renderTimeline({
      ...baseTimeline,
      periods: [{ ...baseTimeline.periods[0], candidateKind: 'ai_handoff' }],
    });
    expect(aiImportedHtml).toContain('Imported with AI assistant');
    expect(aiImportedHtml).not.toContain('Edited by you');

    const previewHtml = renderToStaticMarkup(
      <div>
        {renderScopePreviewSection(
          'Your Rate Plan Changes',
          [
            {
              reviewHash: 'h1',
              siteId: 'site-1',
              scope: 'actual',
              effectiveFrom: '2026-01-01',
              effectiveTo: null,
              currency: 'USD',
              unit: 'kWh',
              timezone: 'America/Chicago',
              holidaysUseWeekendSchedule: true,
              recalculatesHistory: false,
              recalculatesFromHistoryStart: false,
              recalculationRange: null,
              affectsPowerwallPlan: false,
              candidatePlan: null,
              affectedIntervals: [
                {
                  effectiveFrom: '2026-01-01',
                  effectiveTo: null,
                  kind: 'replace',
                  before: null,
                  beforeIsFallback: false,
                  after: null,
                  hasBuyRateChanges: true,
                  hasSellRateChanges: false,
                  hasRateChanges: true,
                  hasPeriodNameChanges: false,
                  restoration: { status: 'not_applicable' },
                  seasons: [
                    {
                      fromMonth: 1,
                      fromDay: 1,
                      toMonth: 12,
                      toDay: 31,
                      beforeSeasonName: 'All Year',
                      afterSeasonName: 'All Year',
                      hasBuyRateChanges: true,
                      hasSellRateChanges: false,
                      hasRateChanges: true,
                      hasPeriodNameChanges: false,
                      weekdayRows: [],
                      weekendRows: [
                        {
                          fromHour: 0,
                          fromMinute: 0,
                          toHour: 24,
                          toMinute: 0,
                          before: { touName: 'OFF_PEAK', buyRate: 0.1, sellRate: 0.05 },
                          after: { touName: 'OFF_PEAK', buyRate: 0.14, sellRate: 0.05 },
                          buyRateDelta: 0.04,
                          sellRateDelta: 0,
                          buyRateChanged: true,
                          sellRateChanged: false,
                          rateChanged: true,
                          periodNameChanged: false,
                        },
                      ],
                    },
                  ],
                },
              ],
              unchangedOutsidePeriods: [],
              restoration: {
                preservedOriginals: [],
                restoredOriginals: [],
                unavailableRanges: [],
                canApplyRestoration: false,
              },
              approximationNotes: [
                { kind: 'day_specific_schedule', message: 'Sunday rates differ from Saturday.' },
              ],
              summary: {
                hasBuyRateChanges: true,
                hasSellRateChanges: false,
                hasRateChanges: true,
                hasPeriodNameChanges: false,
                fillsGap: false,
                replacesExistingPlan: true,
              },
            },
          ],
          'USD'
        )}
      </div>
    );
    expect(previewHtml).toContain('Sat – Sun &amp; Holidays');
    expect(previewHtml).toContain('0.14/kWh');
    expect(previewHtml).toContain('Sunday rates differ from Saturday.');
  });
});

describe('teslaDivergenceCopy', () => {
  const base = { latestTariffId: 1, latestTariffName: 'We Energies Prior', differsFromActiveManual: true, syncAvailable: false, syncUnavailableReason: null, lastSync: null };

  it('says the custom plan is newer when it was saved after Tesla last changed', () => {
    const copy = teslaDivergenceCopy({ ...base, latestUpdatedAt: '2026-10-01T00:00:00Z', activeManualUpdatedAt: '2026-11-01T00:00:00Z' });
    expect(copy.title).toBe("Your custom plan is newer than Tesla's");
    expect(copy.detail).toContain('Oct 1, 2026');
  });

  it('says Tesla changed after the custom plan when Tesla is newer', () => {
    const copy = teslaDivergenceCopy({ ...base, latestUpdatedAt: '2026-11-02T00:00:00Z', activeManualUpdatedAt: '2026-10-01T00:00:00Z' });
    expect(copy.title).toBe('Tesla changed its plan after your custom plan');
  });

  it('falls back to a neutral message without dates', () => {
    expect(teslaDivergenceCopy({ ...base, latestUpdatedAt: null }).title).toBe("Tesla's plan differs from your custom plan");
  });
});
