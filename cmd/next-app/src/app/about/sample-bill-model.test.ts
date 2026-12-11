import { describe, expect, it } from 'vitest';
import type { BillOutlookPoint } from '@/lib/bill-outlook-history';

import { buildSampleBillModel } from './sample-bill-model';

const now = new Date('2026-12-18T18:00:00Z');
const model = buildSampleBillModel(now);

describe('buildSampleBillModel', () => {
    it('places now inside the billing cycle', () => {
        expect(Date.parse(model.cycleStart)).toBeLessThan(now.getTime());
        expect(Date.parse(model.cycleEnd)).toBeGreaterThan(now.getTime());
        expect(model.now).toBe(now.toISOString());
    });

    it('adds period costs up to the cost so far', () => {
        const sum = model.periodsSoFar.reduce((total, period) => total + (period.cost ?? 0), 0);
        expect(sum).toBeCloseTo(model.estimatedCostSoFar ?? Number.NaN, 2);
    });

    it('is a complete bill the cards will render', () => {
        expect(model.isIncompleteAttribution).toBe(false);
        expect(model.recordedPoints.length).toBeGreaterThan(1);
        expect(model.projectedPoints.length).toBeGreaterThan(1);
        expect(model.recordedPoints.at(-1)?.estimatedCost).toBeCloseTo(model.estimatedCostSoFar ?? Number.NaN, 2);
        expect(Date.parse(model.projectedPoints.at(-1)?.date ?? '')).toBe(Date.parse(model.cycleEnd));
    });

    it('records uneven days, not a straight line', () => {
        const peak = (point: BillOutlookPoint) => point.periods.find((p) => p.periodName === 'PEAK')?.netGridKwh ?? 0;
        const steps = model.recordedPoints.slice(1).map((point, i) => peak(point) - peak(model.recordedPoints[i]));
        expect(steps.some((step) => step > 0.5)).toBe(true);
        expect(steps.some((step) => step < -0.5)).toBe(true);
    });

    it('adds no Peak use on weekends, lined up with the real calendar', () => {
        const peak = (point: BillOutlookPoint) => point.periods.find((p) => p.periodName === 'PEAK')?.netGridKwh ?? 0;
        const points = model.recordedPoints;
        for (let i = 1; i < points.length - 1; i++) {
            const dayStart = new Date(Date.parse(points[i].date) - 24 * 60 * 60 * 1000);
            const weekday = new Intl.DateTimeFormat('en-US', { timeZone: model.timeZone, weekday: 'short' }).format(
                new Date(dayStart.getTime() + 12 * 60 * 60 * 1000),
            );
            if (weekday === 'Sat' || weekday === 'Sun') {
                expect(peak(points[i]) - peak(points[i - 1])).toBeCloseTo(0, 5);
            }
        }
    });

    it('estimates a sensible cycle total on the first day of the cycle', () => {
        const midMonth = buildSampleBillModel(new Date('2026-12-18T18:00:00Z')).projectedPoints.at(-1)?.estimatedCost ?? 0;
        for (const iso of ['2026-12-01T06:00:00Z', '2026-12-01T07:00:00Z', '2026-12-01T18:00:00Z']) {
            const firstDay = buildSampleBillModel(new Date(iso)).projectedPoints.at(-1)?.estimatedCost ?? 0;
            expect(firstDay).toBeGreaterThan(midMonth * 0.5);
            expect(firstDay).toBeLessThan(midMonth * 2);
        }
    });

    it('follows the month of now near a month boundary', () => {
        const early = buildSampleBillModel(new Date('2027-03-01T12:00:00Z'));
        expect(Date.parse(early.cycleStart)).toBeLessThan(Date.parse(early.now));
        expect(Date.parse(early.cycleEnd)).toBeGreaterThan(Date.parse(early.now));
    });
});
