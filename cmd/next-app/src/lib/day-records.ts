import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate, parseSiteLocalDateToMidnight } from './date-utils';
import { flowSlots } from './energy-flow-slots';
import type { DayRecordStatus } from './prototypes/day-attribution';
import type { EnergyHistoryDay } from './prototypes/compact-history-store';

/** Per-day energy totals in Wh, with the sign rules of `rollupDay`: import/export from grid, charge/discharge from battery. */
export interface DayEnergyTotals { solarWh: number; loadWh: number; importWh: number; exportWh: number; chargeWh: number; dischargeWh: number }

/** Off-grid sample that does not fall on a 5-minute slot boundary. */
export interface ExtraDaySampleJson {
    timestamp: string;
    solarWh: number;
    loadWh: number;
    gridWh: number;
    batteryWh: number;
    batterySoc: number | null;
}

export type DayRecordJson = {
    day: string; dayStart: string; status: DayRecordStatus | 'missing'; final: boolean; fetchedAt: string | null;
} & Partial<ReturnType<typeof flowSlots>> & {
    totals?: DayEnergyTotals;
    extraSamples?: ExtraDaySampleJson[];
};

const SLOT_MS = 300_000;
const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

function offGridSamples(day: EnergyHistoryDay): ExtraDaySampleJson[] | undefined {
    const extras: ExtraDaySampleJson[] = [];
    for (const sample of day.samples) {
        const offset = +sample.timestamp - +day.dayStart;
        if (offset >= 0 && offset % SLOT_MS === 0 && offset / SLOT_MS < day.expectedSlots) continue;
        extras.push({
            timestamp: sample.timestamp.toISOString(),
            solarWh: round1(sample.solarWh),
            loadWh: round2(sample.loadWh),
            gridWh: round2(sample.gridWh),
            batteryWh: round2(sample.batteryWh),
            batterySoc: sample.batterySoc === null ? null : round1(sample.batterySoc),
        });
    }
    return extras.length > 0 ? extras : undefined;
}

/** A day's totals from its 5-minute samples; an empty day is all zero. */
export function dayTotals(day: EnergyHistoryDay): DayEnergyTotals {
    const totals = { solarWh: 0, loadWh: 0, importWh: 0, exportWh: 0, chargeWh: 0, dischargeWh: 0 };
    for (const sample of day.samples) {
        totals.solarWh += sample.solarWh;
        totals.loadWh += sample.loadWh;
        totals.importWh += Math.max(sample.gridWh, 0);
        totals.exportWh += Math.max(-sample.gridWh, 0);
        totals.chargeWh += Math.max(sample.batteryWh, 0);
        totals.dischargeWh += Math.max(-sample.batteryWh, 0);
    }
    return {
        solarWh: round1(totals.solarWh),
        loadWh: round1(totals.loadWh),
        importWh: round1(totals.importWh),
        exportWh: round1(totals.exportWh),
        chargeWh: round1(totals.chargeWh),
        dischargeWh: round1(totals.dischargeWh),
    };
}

/**
 * A day is final once its answer cannot change: `complete` and `gapped` days, and an `empty`
 * day whose Tesla answer is settled. `open` days are still filling.
 */
export function dayIsFinal(day: Pick<EnergyHistoryDay, 'status' | 'dayStart'>, settledEmptyStarts: ReadonlySet<number>): boolean {
    if (day.status === 'complete' || day.status === 'gapped') return true;
    if (day.status === 'empty') return settledEmptyStarts.has(+day.dayStart);
    return false;
}

/** The JSON for one stored day: its flow slots, `final` and `totals`. */
export function dayRecordJson(day: EnergyHistoryDay, timeZone: string, settledEmptyStarts: ReadonlySet<number>): DayRecordJson {
    const extraSamples = offGridSamples(day);
    return {
        day: formatSiteDate(day.dayStart, timeZone),
        dayStart: day.dayStart.toISOString(),
        status: day.status,
        final: dayIsFinal(day, settledEmptyStarts),
        fetchedAt: day.fetchedAt?.toISOString() ?? null,
        ...flowSlots(day),
        totals: dayTotals(day),
        ...(extraSamples ? { extraSamples } : {}),
    };
}

/** Every site-local date in [fromDay, throughDay] (YYYY-MM-DD, inclusive): the stored day's JSON, or a `missing` entry. */
export function withMissingDays(stored: DayRecordJson[], fromDay: string, throughDay: string, timeZone: string): DayRecordJson[] {
    const byDay = new Map(stored.map(record => [record.day, record]));
    const result: DayRecordJson[] = [];
    const last = Temporal.PlainDate.from(throughDay);
    for (let date = Temporal.PlainDate.from(fromDay); Temporal.PlainDate.compare(date, last) <= 0; date = date.add({ days: 1 })) {
        const day = date.toString();
        result.push(byDay.get(day) ?? {
            day,
            dayStart: parseSiteLocalDateToMidnight(day, timeZone).toISOString(),
            status: 'missing',
            final: false,
            fetchedAt: null,
        });
    }
    return result;
}
