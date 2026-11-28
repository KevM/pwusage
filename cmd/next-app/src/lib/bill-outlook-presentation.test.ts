import { describe, expect, it } from 'vitest';
import {
    buildBillSavingsPresentation,
    EMPTY_PROJECTION_MESSAGE,
    ESTIMATE_COVERAGE_NOTE,
    formatBalanceLabel,
    formatCycleSubtitle,
    formatDaysLeftLabel,
    formatObservedThrough,
    formatProjectedAmount,
    formatProjectionBasis,
    formatProjectionLabel,
    formatSoFarAmount,
    getDaysLeft,
    getFillFraction,
    INCOMPLETE_HISTORY_MESSAGE,
    isFinalWeek,
} from './bill-outlook-presentation';
import type { BillOutlookViewModel } from './bill-outlook-service';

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
        periodsSoFar: [],
        recordedPoints: [],
        projectedPoints: [
            {
                date: '2026-11-26T17:55:00.000Z',
                buckets: [],
                complete: true,
                estimatedCost: 42.5,
                periods: [],
            },
            {
                date: '2026-12-01T06:00:00.000Z',
                buckets: [],
                complete: true,
                estimatedCost: 68.4,
                periods: [],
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

describe('bill-outlook-presentation', () => {
    it('formats So far amounts and unavailable state', () => {
        expect(formatSoFarAmount(42.5, 'USD')).toBe('$42.50');
        expect(formatSoFarAmount(-12.3, 'USD')).toBe('-$12.30');
        expect(formatSoFarAmount(null, 'USD')).toBe('Unavailable');
    });

    it('formats By cycle end vs By <Month Day> and rounded projected amounts', () => {
        expect(
            formatProjectionLabel('2026-12-01T06:00:00.000Z', '2026-12-01T06:00:00.000Z', 'America/Chicago'),
        ).toBe('By cycle end');
        expect(
            formatProjectionLabel('2026-11-28T06:00:00.000Z', '2026-12-01T06:00:00.000Z', 'America/Chicago'),
        ).toBe('By Nov 28');
        expect(formatProjectedAmount(68.4, 'USD')).toBe('about $68');
    });

    it('gates fillFraction when negative, credit, or falling', () => {
        expect(getFillFraction(42.5, 85)).toBeCloseTo(0.5);
        expect(getFillFraction(-5, 50)).toBeNull();
        expect(getFillFraction(50, 0)).toBeNull();
        expect(getFillFraction(50, -10)).toBeNull();
        expect(getFillFraction(60, 50)).toBeNull();
    });

    it('computes local calendar daysLeft in site.timezone', () => {
        expect(getDaysLeft('2026-11-30T23:00:00.000Z', '2026-12-01T06:00:00.000Z', 'America/Chicago')).toBe(1);
        expect(getDaysLeft('2026-12-01T07:00:00.000Z', '2026-12-01T18:00:00.000Z', 'America/Chicago')).toBe(0);
        expect(getDaysLeft('2026-12-01T06:00:00.000Z', '2026-12-01T06:00:00.000Z', 'America/Chicago')).toBeNull();
        expect(formatDaysLeftLabel(0)).toBe('Ends today');
        expect(formatDaysLeftLabel(1)).toBe('1 day left');
        expect(formatDaysLeftLabel(5)).toBe('5 days left');
        expect(isFinalWeek(7)).toBe(true);
        expect(isFinalWeek(8)).toBe(false);
    });

    it('builds final-7-days bestShift presentation only when qualified', () => {
        const qualified = buildBillSavingsPresentation(makeModel(), 5);
        expect(qualified).not.toBeNull();
        expect(qualified?.rowHeadline).toBe('Could save about $3.72 by cycle end');
        expect(qualified?.expandedHeadline).toBe('Run heavy energy use in Off-Peak');
        expect(qualified?.flowCopy).toBe(
            "Moving about 12.4 kWh of use from Peak, where you pay $0.34/kWh, to Off-Peak, where you'd only earn $0.04/kWh.",
        );
        expect(qualified?.ctaLabel).toBe('Time a Job in Smart Shift');
        expect(qualified?.ctaHref).toBe('/site/site-1?view=smart-shift');
        expect(qualified?.ctaCaption).toBe('Smart Shift finds the cheapest start for one job.');

        // Outside final 7 days
        expect(buildBillSavingsPresentation(makeModel(), 8)).toBeNull();
        // Below $0.25 threshold
        const smallModel = makeModel();
        smallModel.bestShift = { ...smallModel.bestShift!, savings: 0.24 };
        expect(buildBillSavingsPresentation(smallModel, 3)).toBeNull();
        // Partial projection not reaching cycleEnd
        const partialModel = makeModel();
        partialModel.projectedPoints[1].date = '2026-11-29T06:00:00.000Z';
        expect(buildBillSavingsPresentation(partialModel, 3)).toBeNull();
    });

    it('formats basis, metadata, and per-lane balance labels following voice-and-terms', () => {
        expect(formatProjectionBasis(false, true)).toBe('Based on your recent grid history.');
        expect(formatProjectionBasis(true, false)).toBe('Based on the solar forecast and typical home use.');
        expect(formatProjectionBasis(true, true)).toBe(
            'Based on the solar forecast and typical home use, with recent grid history where the forecast ends.',
        );

        expect(formatBalanceLabel(0.04)).toBe('Even');
        expect(formatBalanceLabel(-3.24)).toBe('Export cushion · 3.2 kWh');
        expect(formatBalanceLabel(4.56)).toBe('Import gap · 4.6 kWh');

        expect(
            formatCycleSubtitle('Home', '2026-11-01T05:00:00.000Z', '2026-12-01T06:00:00.000Z', 'America/Chicago'),
        ).toBe('Home · Billing cycle Nov 1–Dec 1');

        const fresh = formatObservedThrough(
            '2026-11-26T17:55:00.000Z',
            'America/Chicago',
            '2026-11-26T18:00:00.000Z',
        );
        expect(fresh.isStale).toBe(false);
        expect(fresh.label).toContain('Energy through ');

        const stale = formatObservedThrough(
            '2026-11-26T17:00:00.000Z',
            'America/Chicago',
            '2026-11-26T18:00:00.000Z',
        );
        expect(stale.isStale).toBe(true);

        const copyCorpus = [
            ESTIMATE_COVERAGE_NOTE,
            INCOMPLETE_HISTORY_MESSAGE,
            EMPTY_PROJECTION_MESSAGE,
            formatProjectionBasis(false, true),
            formatProjectionBasis(true, true),
        ].join(' ');
        expect(copyCorpus).not.toMatch(/!|\bTOU\b|\btariff\b/i);
    });
});
