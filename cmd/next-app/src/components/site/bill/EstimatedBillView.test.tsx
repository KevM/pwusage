import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EstimatedBillView } from '@/components/site/EstimatedBillView';
import { BillEstimateHeaderCard } from '@/components/site/bill/BillEstimateHeaderCard';
import { BillOutlookLanesCard, buildOutlookLanes, buildScrubberPoints } from '@/components/site/bill/BillOutlookLanesCard';
import { BillSavingsCallout } from '@/components/site/bill/BillSavingsCallout';
import {
    buildBillSavingsPresentation,
    EMPTY_PROJECTION_MESSAGE,
    formatOutlookDateShort,
    getDaysLeft,
    getLaneSummary,
    INCOMPLETE_HISTORY_MESSAGE,
} from '@/lib/bill-outlook-presentation';
import type { BillOutlookViewModel } from '@/lib/bill-outlook-service';

function makeModel(overrides: Partial<BillOutlookViewModel> = {}): BillOutlookViewModel {
    return {
        siteId: 'site-1',
        siteName: 'Home',
        timeZone: 'America/Chicago',
        currency: 'USD',
        cycleStart: '2026-11-01T05:00:00.000Z',
        cycleEnd: '2026-12-01T06:00:00.000Z',
        now: '2026-11-26T18:00:00.000Z',
        observedThrough: '2026-11-26T17:55:00.000Z',
        estimatedCostSoFar: 42.5,
        periodsSoFar: [
            { tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 12.4, cost: 4.5 },
            { tariffName: 'Standard', periodName: 'OFF_PEAK', netGridKwh: -6.2, cost: -0.25 },
        ],
        recordedPoints: [
            {
                date: '2026-11-10T06:00:00.000Z',
                buckets: [],
                complete: true,
                estimatedCost: 18.0,
                periods: [
                    { tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 5.0 },
                    { tariffName: 'Standard', periodName: 'OFF_PEAK', netGridKwh: -2.0 },
                ],
            },
            {
                date: '2026-11-26T17:55:00.000Z',
                buckets: [],
                complete: true,
                estimatedCost: 42.5,
                periods: [
                    { tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 12.4 },
                    { tariffName: 'Standard', periodName: 'OFF_PEAK', netGridKwh: -6.2 },
                ],
            },
        ],
        projectedPoints: [
            {
                date: '2026-11-26T17:55:00.000Z',
                buckets: [],
                complete: true,
                estimatedCost: 42.5,
                periods: [
                    { tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 12.4 },
                    { tariffName: 'Standard', periodName: 'OFF_PEAK', netGridKwh: -6.2 },
                ],
            },
            {
                date: '2026-12-01T06:00:00.000Z',
                buckets: [],
                complete: true,
                estimatedCost: 68.4,
                periods: [
                    { tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 19.8 },
                    { tariffName: 'Standard', periodName: 'OFF_PEAK', netGridKwh: -8.5 },
                ],
            },
        ],
        usesSolar: false,
        usesHistory: true,
        bestShift: {
            cushion: {
                start: '2026-11-27T18:00:00.000Z',
                end: '2026-11-27T22:00:00.000Z',
                periodKey: 't1|OFF_PEAK',
                name: 'OFF_PEAK',
                buyRate: 0.12,
                sellRate: -0.04,
                tariffName: 'Standard',
                periodName: 'OFF_PEAK',
            },
            gap: {
                start: '2026-11-27T22:00:00.000Z',
                end: '2026-11-28T02:00:00.000Z',
                periodKey: 't1|PEAK',
                name: 'PEAK',
                buyRate: 0.34,
                sellRate: -0.04,
                tariffName: 'Standard',
                periodName: 'PEAK',
            },
            energyKwh: 12.4,
            savings: 3.72,
        },
        isCompleteHistory: true,
        isIncompleteAttribution: false,
        solarAttribution: null,
        ...overrides,
    };
}

describe('EstimatedBillView and Bill Outlook components', () => {
    it('renders current cycle header, final-7-days savings callout, lanes, and metadata', () => {
        const model = makeModel();
        const html = renderToStaticMarkup(
            <EstimatedBillView
                outlookModel={model}
                billNavSlot={<div data-testid="nav">Nav</div>}
                billSummarySlot={<div data-testid="summary">Summary</div>}
            />,
        );

        expect(html).toContain('Estimated Monthly Bill');
        expect(html).toContain('So far');
        expect(html).toContain('$42.50');
        expect(html).toContain('By cycle end');
        expect(html).toContain('about $68');
        expect(html).toContain('5 days left');
        expect(html).toContain('Could save about $3.72 by cycle end');
        expect(html).toContain('Bill outlook');
        expect(html).toContain('Peak');
        expect(html).toContain('Off-Peak');
        expect(html).toContain('Import gap · 12.4 kWh');
        expect(html).toContain('Export cushion · 6.2 kWh');
        expect(html).toContain('Inspect bill outlook date');
        expect(html).toContain('aria-live="polite"');
        expect(html).toContain('Home · Billing cycle Nov 1–Dec 1');
        expect(html).toContain('Based on your recent grid history.');
    });

    it('renders incomplete history banner without By cycle end', () => {
        const model = makeModel({
            isCompleteHistory: false,
            projectedPoints: [],
            bestShift: null,
        });
        const html = renderToStaticMarkup(<BillEstimateHeaderCard model={model} />);

        expect(html).toContain('$42.50');
        expect(html).not.toContain('By cycle end');
        expect(html).toContain(INCOMPLETE_HISTORY_MESSAGE);
    });

    it('renders empty projection notice when history is complete but projection is empty', () => {
        const model = makeModel({
            isCompleteHistory: true,
            projectedPoints: [],
            bestShift: null,
        });
        const html = renderToStaticMarkup(<BillEstimateHeaderCard model={model} />);

        expect(html).toContain('$42.50');
        expect(html).toContain(EMPTY_PROJECTION_MESSAGE);
    });

    it('renders BillSavingsCallout with Smart Shift link copy', () => {
        const model = makeModel();
        const daysLeft = getDaysLeft(model.now, model.cycleEnd, model.timeZone);
        const savings = buildBillSavingsPresentation(model, daysLeft)!;
        const html = renderToStaticMarkup(<BillSavingsCallout savings={savings} />);

        expect(html).toContain('Could save about $3.72 by cycle end');
        expect(html).toContain('aria-expanded="false"');
    });

    it('builds aligned lanes and scrubber points that drive live lane header summaries', () => {
        const model = makeModel();
        const scrubberPoints = buildScrubberPoints(model);
        expect(scrubberPoints).toHaveLength(3);

        const { lanes, distinctTariffsCount } = buildOutlookLanes(model);
        expect(distinctTariffsCount).toBe(1);
        expect(lanes.map((lane) => lane.periodName)).toEqual(['OFF_PEAK', 'PEAK']);

        // Selecting the final projected point updates lane summaries
        const projectedEnd = scrubberPoints[2];
        expect(formatOutlookDateShort(projectedEnd.date, model.timeZone)).toBe('12/1/26');
        expect(
            getLaneSummary('Standard', 'PEAK', model.periodsSoFar, projectedEnd.periods),
        ).toBe('Import gap · 19.8 kWh');
        expect(
            getLaneSummary('Standard', 'OFF_PEAK', model.periodsSoFar, projectedEnd.periods),
        ).toBe('Export cushion · 8.5 kWh');

        const html = renderToStaticMarkup(<BillOutlookLanesCard model={model} />);
        expect(html).toContain('Recorded');
        expect(html).toContain('Estimated');
        expect(html).toContain('aria-label="Inspect bill outlook date"');
    });
});
