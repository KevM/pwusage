import { describe, it, expect } from 'vitest';
import type { EnergyHistoryDay, EnergyHistorySample } from './prototypes/compact-history-store';
import { flowSlots } from './energy-flow-slots';
import { dayIsFinal, dayRecordJson, dayTotals, withMissingDays } from './day-records';

const TZ = 'America/Chicago';

function sample(timestamp: Date, values: { solar: number; load: number; grid: number; battery: number }): EnergyHistorySample {
    return { timestamp, solarWh: values.solar, loadWh: values.load, gridWh: values.grid, batteryWh: values.battery, batterySoc: null };
}

function day(overrides: Partial<EnergyHistoryDay> = {}): EnergyHistoryDay {
    return {
        dayStart: new Date('2026-11-02T06:00:00.000Z'),
        status: 'complete',
        fetchedAt: new Date('2026-11-03T01:00:00.000Z'),
        expectedSlots: 288,
        samples: [],
        ...overrides,
    };
}

describe('dayTotals', () => {
    it('sums samples with rollupDay\'s sign rules', () => {
        const dayStart = new Date('2026-11-02T06:00:00.000Z');
        const totals = dayTotals(day({
            samples: [
                sample(dayStart, { solar: 10, load: 4, grid: 3, battery: -2 }),
                sample(new Date(+dayStart + 300000), { solar: 5, load: 6, grid: -1, battery: 1 }),
            ],
        }));
        expect(totals).toEqual({ solarWh: 15, loadWh: 10, importWh: 3, exportWh: 1, chargeWh: 1, dischargeWh: 2 });
    });

    it('rounds to 0.1 Wh', () => {
        const dayStart = new Date('2026-11-02T06:00:00.000Z');
        const totals = dayTotals(day({
            samples: [
                sample(dayStart, { solar: 0.04, load: 0, grid: 0, battery: 0 }),
                sample(new Date(+dayStart + 300000), { solar: 0.04, load: 0, grid: 0, battery: 0 }),
            ],
        }));
        expect(totals.solarWh).toBe(0.1);
    });

    it('is all zero for an empty day', () => {
        expect(dayTotals(day({ status: 'empty', samples: [] }))).toEqual({
            solarWh: 0, loadWh: 0, importWh: 0, exportWh: 0, chargeWh: 0, dischargeWh: 0,
        });
    });
});

describe('dayIsFinal', () => {
    const empty = day({ status: 'empty', samples: [] });
    it('is true for complete and gapped days', () => {
        expect(dayIsFinal(day({ status: 'complete' }), new Set())).toBe(true);
        expect(dayIsFinal(day({ status: 'gapped' }), new Set())).toBe(true);
    });
    it('is false for an open day', () => {
        expect(dayIsFinal(day({ status: 'open' }), new Set())).toBe(false);
    });
    it('is true for an empty day whose start is settled', () => {
        expect(dayIsFinal(empty, new Set([+empty.dayStart]))).toBe(true);
    });
    it('is false for an empty day that is not settled', () => {
        expect(dayIsFinal(empty, new Set([+empty.dayStart + 1]))).toBe(false);
    });
});

describe('dayRecordJson', () => {
    it('keeps flowSlots output and adds final and totals', () => {
        const d = day({
            samples: [sample(new Date('2026-11-02T06:05:00.000Z'), { solar: 10, load: 4, grid: 3, battery: -2 })],
        });
        expect(dayRecordJson(d, TZ, new Set())).toEqual({
            day: '2026-11-02',
            dayStart: '2026-11-02T06:00:00.000Z',
            status: 'complete',
            final: true,
            fetchedAt: '2026-11-03T01:00:00.000Z',
            ...flowSlots(d),
            totals: dayTotals(d),
        });
    });
});

describe('withMissingDays', () => {
    it('fills absent dates with missing entries in date order', () => {
        const stored = dayRecordJson(day({ dayStart: new Date('2026-11-02T06:00:00.000Z') }), TZ, new Set());
        const result = withMissingDays([stored], '2026-11-01', '2026-11-03', TZ);
        expect(result).toHaveLength(3);
        expect(result[1]).toBe(stored);
        const missing = { day: '2026-11-01', dayStart: '2026-11-01T05:00:00.000Z', status: 'missing', final: false, fetchedAt: null };
        expect(result[0]).toEqual(missing);
        expect(result[2]).toEqual({ day: '2026-11-03', dayStart: '2026-11-03T06:00:00.000Z', status: 'missing', final: false, fetchedAt: null });
        expect(result[0]).not.toHaveProperty('totals');
        expect(result[0]).not.toHaveProperty('solarWh');
    });

    it('uses site-local midnight across DST', () => {
        const result = withMissingDays([], '2026-03-07', '2026-03-09', TZ);
        expect(result.map(d => d.dayStart)).toEqual([
            '2026-03-07T06:00:00.000Z',
            '2026-03-08T06:00:00.000Z',
            '2026-03-09T05:00:00.000Z',
        ]);
    });
});
