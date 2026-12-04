import { describe, expect, it } from 'vitest';
import { dayRecordJson, type DayRecordJson } from '../day-records';
import type { EnergyData, Tariff } from '../db-types';
import type { MobileLivePowerContract } from '../mobile-dashboard-contract';
import { Schedule } from '../schedule';
import { sumTodayRows } from '../today-totals';
import {
    activePeriodKey,
    buildSparklines,
    dayToEnergyRows,
    deriveActiveTariffLabel,
    deriveLoadHeadroom,
    latestSlotPower,
    todayPeriodsFromDay,
    todayTotalsFromDay,
    type PriorCycleBalances,
} from './derive';

const SLOTS = 288;

/** A UTC day record with every slot set from `fill(slot)` up to `throughSlot` (exclusive). */
function day(date: string, fill: (slot: number) => { solar: number; grid: number; load: number }, throughSlot = SLOTS): DayRecordJson {
    const solarWh: (number | null)[] = Array(SLOTS).fill(null);
    const gridWh: (number | null)[] = Array(SLOTS).fill(null);
    const loadWh: (number | null)[] = Array(SLOTS).fill(null);
    for (let slot = 0; slot < throughSlot; slot++) {
        const v = fill(slot);
        solarWh[slot] = v.solar;
        gridWh[slot] = v.grid;
        loadWh[slot] = v.load;
    }
    return {
        day: date, dayStart: `${date}T00:00:00.000Z`, status: 'open', final: false, fetchedAt: `${date}T12:00:00.000Z`,
        solarWh, gridWh, loadWh, batteryWh: Array(SLOTS).fill(null), batterySoc: Array(SLOTS).fill(null),
    };
}

function power(at: string, live: Partial<MobileLivePowerContract['live']> = {}): MobileLivePowerContract {
    return {
        version: 1, siteID: 's1',
        live: { solarPower: 5000, loadPower: 800, batteryPower: 0, gridPower: -4200, ...live },
        stateOfCharge: 80,
        sources: { liveStatusAt: at, stateOfChargeAt: at },
    };
}

/** Peak 16:00–21:00 every day, Off-Peak otherwise (UTC). */
function touTariffs(): Tariff[] {
    const schedule = (id: number, name: string | null, fromHour: number | null, toHour: number | null) => ({
        id, season_id: 2, name, buy_rate: 0.3, sell_rate: 0.05,
        from_day_of_week: 0, to_day_of_week: 6, from_hour: fromHour, from_minute: fromHour === null ? null : 0,
        to_hour: toHour, to_minute: toHour === null ? null : 0,
    });
    return [{
        id: 1, site_id: 's1', name: 'EV2-A', updated: new Date('2026-01-01'),
        seasons: [{
            id: 2, tariff_id: 1, name: 'Winter', from_month: 1, from_day: 1, to_month: 12, to_day: 31,
            buy_rate: 0.3, sell_rate: 0.05,
            schedules: [schedule(3, 'Peak', 16, 21), schedule(4, 'Off-Peak', null, null)],
        }],
    }] as unknown as Tariff[];
}

describe('buildSparklines', () => {
    it('averages 5-minute slots into 15-minute watts over the rolling 24 hours and appends the live reading', () => {
        const yesterday = day('2026-12-01', () => ({ solar: 100, grid: -50, load: 25 }));
        // Today through 06:00 (72 slots); 10 Wh per 5 minutes is 120 W.
        const today = day('2026-12-02', slot => ({ solar: 0, grid: slot % 3 === 0 ? 30 : 0, load: 10 }), 72);
        const now = new Date('2026-12-02T06:00:00.000Z');
        const { series, scales } = buildSparklines([today, yesterday], power('2026-12-02T05:59:30.000Z'), now);

        // 24 h before now: yesterday from 06:00 (72 bins) + today's 24 bins, + live.
        expect(series.load).toHaveLength(72 + 24 + 1);
        expect(series.load[0]).toEqual({ timestamp: '2026-12-01T06:00:00.000Z', watts: 300 });
        expect(series.load[72]).toEqual({ timestamp: '2026-12-02T00:00:00.000Z', watts: 120 });
        // Grid bin: (30 + 0 + 0) / 3 Wh per 5 minutes = 120 W.
        expect(series.grid[72].watts).toBeCloseTo(120);
        expect(series.solar.at(-1)).toEqual({ timestamp: '2026-12-02T05:59:30.000Z', watts: 5000 });
        expect(scales.solar).toEqual({ minWatts: 0, maxWatts: 5000 });
        expect(scales.grid).toEqual({ minWatts: -4200, maxWatts: 120 });
    });

    it('skips missing slots and replaces a history point at the live timestamp', () => {
        const today = day('2026-12-02', () => ({ solar: 1, grid: 1, load: 1 }), 3);
        today.loadWh![1] = null;
        const now = new Date('2026-12-02T00:20:00.000Z');
        const { series } = buildSparklines([today], power('2026-12-02T00:00:00.000Z', { loadPower: 42 }), now);
        expect(series.load).toEqual([{ timestamp: '2026-12-02T00:00:00.000Z', watts: 42 }]);
    });

    it('drops a live reading older than the latest history bin so the series stays in time order', () => {
        const today = day('2026-12-02', () => ({ solar: 1, grid: 1, load: 1 }), 12);
        const now = new Date('2026-12-02T01:00:00.000Z');
        const { series } = buildSparklines([today], power('2026-12-02T00:20:00.000Z', { loadPower: 42 }), now);
        const times = series.load.map(point => Date.parse(point.timestamp));
        expect(times).toEqual([...times].sort((a, b) => a - b));
        expect(series.load.at(-1)?.timestamp).toBe('2026-12-02T00:45:00.000Z');
    });

    it('returns empty series and zero scales without data', () => {
        const { series, scales } = buildSparklines([null, undefined], null, new Date());
        expect(series).toEqual({ solar: [], grid: [], load: [] });
        expect(scales.load).toEqual({ minWatts: 0, maxWatts: 0 });
    });
});

describe('deriveActiveTariffLabel', () => {
    it('advances across TOU boundaries locally', () => {
        expect(deriveActiveTariffLabel(touTariffs(), 'UTC', new Date('2026-12-02T17:00:00Z'))).toBe('Winter - EV2-A');
        expect(deriveActiveTariffLabel([], 'UTC', new Date())).toBe('Unknown');
    });
});

describe('deriveLoadHeadroom', () => {
    const prior: PriorCycleBalances = {
        cycleStart: '2026-11-15T00:00:00.000Z',
        throughDay: '2026-12-02',
        // Peak: 3 kWh exported over completed days; Off-Peak: 10 kWh imported.
        usage: [{ touName: 'Peak', gridUsage: -3000 }, { touName: 'Off-Peak', gridUsage: 10_000 }],
    };

    it('adds today\'s active-period slots to the completed-days balance', () => {
        // Export 100 Wh per 5 minutes from 16:00 to 17:00 (12 slots = 1.2 kWh) during Peak.
        const today = day('2026-12-02', slot => ({ solar: 0, grid: slot >= 192 && slot < 204 ? -100 : 50, load: 0 }), 204);
        const headroom = deriveLoadHeadroom({
            tariffs: touTariffs(), timeZone: 'UTC', today, priorCycle: prior, now: new Date('2026-12-02T17:00:00Z'),
        });
        expect(headroom?.periodName).toBe('Peak');
        expect(headroom?.surplusKwh).toBeCloseTo(4.2);
        expect(headroom?.glyph).not.toBeUndefined();
    });

    it('is unknown once the site day rolls past the rollup, or without a tariff or balances', () => {
        const base = { tariffs: touTariffs(), timeZone: 'UTC', today: null, priorCycle: prior };
        expect(deriveLoadHeadroom({ ...base, now: new Date('2026-12-03T17:00:00Z') })).toBeNull();
        expect(deriveLoadHeadroom({ ...base, tariffs: [], now: new Date('2026-12-02T17:00:00Z') })).toBeNull();
        expect(deriveLoadHeadroom({ ...base, priorCycle: null, now: new Date('2026-12-02T17:00:00Z') })).toBeNull();
        expect(deriveLoadHeadroom({
            ...base, priorCycle: { ...prior, usage: [] }, now: new Date('2026-12-02T17:00:00Z'),
        })).toBeNull();
    });

    it('names an unnamed active period Standard', () => {
        const tariffs = touTariffs();
        const schedules = (tariffs[0] as unknown as { seasons: { schedules: { name: string | null; from_hour: number | null }[] }[] })
            .seasons[0].schedules;
        schedules.splice(0, 1);
        schedules[0].name = null;
        const headroom = deriveLoadHeadroom({
            tariffs, timeZone: 'UTC', today: null,
            priorCycle: { ...prior, usage: [{ touName: 'Standard', gridUsage: -1000 }] },
            now: new Date('2026-12-02T12:00:00Z'),
        });
        expect(headroom).toMatchObject({ periodName: 'Standard', surplusKwh: 1 });
    });
});

describe('dayToEnergyRows and todayTotalsFromDay', () => {
    it('skips null slots, clips past now, and matches sumTodayRows on identical samples', () => {
        const dayStart = new Date('2026-12-02T00:00:00.000Z');
        const samples = [
            { timestamp: new Date('2026-12-02T00:00:00.000Z'), solarWh: 0, loadWh: 150, gridWh: 100, batteryWh: -50, batterySoc: 70 },
            // slot 1 (00:05) intentionally skipped -> null slot
            { timestamp: new Date('2026-12-02T00:10:00.000Z'), solarWh: 400, loadWh: 200, gridWh: -150, batteryWh: 50, batterySoc: 72 },
            // slot 3 (00:15) is after `now`
            { timestamp: new Date('2026-12-02T00:15:00.000Z'), solarWh: 999, loadWh: 999, gridWh: 999, batteryWh: 0, batterySoc: 80 },
        ];
        const json = dayRecordJson(
            { dayStart, status: 'open', fetchedAt: new Date('2026-12-02T00:20:00.000Z'), expectedSlots: SLOTS, samples },
            'UTC',
            new Set(),
        );
        const now = new Date('2026-12-02T00:10:00.000Z');
        const derivedRows = dayToEnergyRows(json, now);
        expect(derivedRows).toHaveLength(2);
        expect(derivedRows[0]).toMatchObject({ solar_power: 0, load_power: 150, grid_power: 100, battery_power: -50, battery_soc: 70 });
        expect(derivedRows[1]).toMatchObject({ solar_power: 400, load_power: 200, grid_power: -150, battery_power: 50, battery_soc: 72 });

        const serverRows: EnergyData[] = samples.slice(0, 2).map(s => ({
            timestamp: s.timestamp,
            site_id: 's1',
            tariff_id: 1,
            tariff_schedule_id: null,
            solar_power: s.solarWh,
            load_power: s.loadWh,
            grid_power: s.gridWh,
            battery_power: s.batteryWh,
            battery_soc: s.batterySoc,
        }));
        expect(todayTotalsFromDay(json, now)).toEqual(sumTodayRows(serverRows));
    });
});

describe('todayPeriodsFromDay', () => {
    it('groups today slots by TOU period up to now and handles null schedule', () => {
        const record = day('2026-12-02', slot => ({ solar: 100, grid: slot >= 192 ? -50 : 25, load: 50 }), 200);
        record.batteryWh = Array(SLOTS).fill(0);
        const now = new Date('2026-12-02T16:20:00.000Z'); // slots 0..196 -> 192 Off-Peak + 5 Peak slots
        const schedule = new Schedule(touTariffs(), 'UTC');
        const grouped = todayPeriodsFromDay(record, schedule, now);
        expect(grouped).toEqual([
            { touName: 'Off-Peak', tariff: { id: 1 }, solarProduction: 192 * 100, homeUsage: 192 * 50, gridUsage: 192 * 25 },
            { touName: 'Peak', tariff: { id: 1 }, solarProduction: 5 * 100, homeUsage: 5 * 50, gridUsage: 5 * -50 },
        ]);

        const unknownOnly = todayPeriodsFromDay(record, null, new Date('2026-12-02T00:05:00.000Z'));
        expect(unknownOnly).toEqual([
            { touName: 'Unknown', tariff: { id: 0 }, solarProduction: 200, homeUsage: 100, gridUsage: 50 },
        ]);
    });
});

describe('latestSlotPower', () => {
    it('returns average watts of the latest non-null slot at or before now using LIVE battery sign', () => {
        const record = day('2026-12-02', () => ({ solar: 100, grid: -20, load: 50 }), 4);
        // Stored batteryWh +30 Wh (charging) -> average -360 W in LIVE convention (+ = discharge)
        record.batteryWh = [0, 0, 30, 0, ...Array(SLOTS - 4).fill(null)];
        record.batterySoc = [50, 51, 52, 53, ...Array(SLOTS - 4).fill(null)];
        // Slot 3 is at 00:15, slot 2 is at 00:10; clip at 00:12
        const result = latestSlotPower(record, new Date('2026-12-02T00:12:00.000Z'));
        expect(result).toEqual({
            timestamp: new Date('2026-12-02T00:10:00.000Z'),
            solarPower: 1200,
            loadPower: 600,
            gridPower: -240,
            batteryPower: -360,
            batterySoc: 52,
        });
    });
});

describe('activePeriodKey', () => {
    it('changes across TOU boundaries', () => {
        const tariffs = touTariffs();
        expect(activePeriodKey(tariffs, 'UTC', new Date('2026-12-02T15:55:00Z')))
            .not.toBe(activePeriodKey(tariffs, 'UTC', new Date('2026-12-02T16:00:00Z')));
    });
});

describe('off-grid samples in DayRecordJson', () => {
    it('preserves off-grid samples in dayRecordJson, dayToEnergyRows, todayTotalsFromDay, and latestSlotPower', () => {
        const dayStart = new Date('2026-12-02T00:00:00.000Z');
        const offGridTs = new Date('2026-12-02T00:00:00.123Z');
        const record = dayRecordJson({
            dayStart,
            status: 'open',
            fetchedAt: offGridTs,
            expectedSlots: 288,
            samples: [{
                timestamp: offGridTs,
                solarWh: 100,
                loadWh: 50,
                gridWh: -50,
                batteryWh: 0,
                batterySoc: 80,
            }],
        }, 'UTC', new Set());

        expect(record.extraSamples).toHaveLength(1);
        expect(record.totals?.solarWh).toBe(100);

        const now = new Date('2026-12-02T01:00:00.000Z');
        const rows = dayToEnergyRows(record, now);
        expect(rows).toHaveLength(1);
        expect(rows[0].timestamp).toEqual(offGridTs);
        expect(todayTotalsFromDay(record, now).solarKwh).toBeCloseTo(0.1);
        expect(latestSlotPower(record, now)).toMatchObject({
            timestamp: offGridTs,
            solarPower: 1200,
            loadPower: 600,
            batterySoc: 80,
        });
    });
});
