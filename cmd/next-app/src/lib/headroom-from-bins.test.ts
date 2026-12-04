import { describe, expect, it } from 'vitest';
import { activePeriodSurplusKwh } from './headroom-from-bins';
import type { UsageData } from './energy-repo';

const MIDNIGHT = new Date('2026-08-24T07:00:00Z');

describe('activePeriodSurplusKwh', () => {
    const prior: UsageData[] = [
        {
            start: MIDNIGHT, homeUsage: 0, gridUsage: -40_000, solarProduction: 0,
            batteryChange: 0, tariff: { id: 1 } as never, touName: 'OFF_PEAK',
        },
        {
            start: MIDNIGHT, homeUsage: 0, gridUsage: 5_000, solarProduction: 0,
            batteryChange: 0, tariff: { id: 1 } as never, touName: 'ON_PEAK',
        },
    ];

    it('adds today onto the prior-day rollup for the active period', () => {
        const today = new Map([['OFF_PEAK', 6]]);
        // prior: -(-40000)/1000 = 40 kWh exported, plus 6 today
        expect(activePeriodSurplusKwh(prior, today, 'OFF_PEAK')).toBeCloseTo(46, 6);
    });

    it('returns a negative surplus when the period is in deficit', () => {
        expect(activePeriodSurplusKwh(prior, new Map(), 'ON_PEAK')).toBeCloseTo(-5, 6);
    });

    it('handles a period present only in today', () => {
        expect(activePeriodSurplusKwh(prior, new Map([['SHOULDER', 2]]), 'SHOULDER')).toBeCloseTo(2, 6);
    });

    it('returns zero for a period in neither source', () => {
        expect(activePeriodSurplusKwh(prior, new Map(), 'MYSTERY')).toBe(0);
    });
});

describe('activePeriodSurplusKwh with no measurements', () => {
    it('returns null when the cycle has no rollup rows and no bins today', () => {
        // A tariff-configured site that has never stored EnergyData must not
        // be reported as a confirmed zero surplus.
        expect(activePeriodSurplusKwh([], new Map(), 'OFF_PEAK')).toBeNull();
    });

    it('still returns a number when only today has data', () => {
        expect(activePeriodSurplusKwh([], new Map([['OFF_PEAK', 3]]), 'OFF_PEAK')).toBeCloseTo(3, 6);
    });

    it('still returns a number when only the prior rollup has data', () => {
        const prior: UsageData[] = [{
            start: MIDNIGHT, homeUsage: 0, gridUsage: -1_000, solarProduction: 0,
            batteryChange: 0, tariff: { id: 1 } as never, touName: 'OFF_PEAK',
        }];
        expect(activePeriodSurplusKwh(prior, new Map(), 'OFF_PEAK')).toBeCloseTo(1, 6);
    });
});
