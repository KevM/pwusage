import { describe, expect, it } from 'vitest';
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

    it('follows the month of now near a month boundary', () => {
        const early = buildSampleBillModel(new Date('2027-03-01T12:00:00Z'));
        expect(Date.parse(early.cycleStart)).toBeLessThan(Date.parse(early.now));
        expect(Date.parse(early.cycleEnd)).toBeGreaterThan(Date.parse(early.now));
    });
});
