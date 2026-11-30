import type { EnergyHistoryDay } from './prototypes/compact-history-store';

const SLOT_MS = 300000;

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

/** One slot per 5 minutes from the day start; slots without a sample on the grid stay null. */
export function flowSlots(day: EnergyHistoryDay): {
    solarWh: (number | null)[];
    loadWh: (number | null)[];
    gridWh: (number | null)[];
    batteryWh: (number | null)[];
    batterySoc: (number | null)[];
} {
    const empty = (): (number | null)[] => Array<number | null>(day.expectedSlots).fill(null);
    const solarWh = empty();
    const loadWh = empty();
    const gridWh = empty();
    const batteryWh = empty();
    const batterySoc = empty();
    for (const sample of day.samples) {
        const offset = +sample.timestamp - +day.dayStart;
        if (offset < 0 || offset % SLOT_MS !== 0 || offset / SLOT_MS >= day.expectedSlots) continue;
        const slot = offset / SLOT_MS;
        solarWh[slot] = round1(sample.solarWh);
        loadWh[slot] = round2(sample.loadWh);
        gridWh[slot] = round2(sample.gridWh);
        batteryWh[slot] = round2(sample.batteryWh);
        batterySoc[slot] = sample.batterySoc === null ? null : round1(sample.batterySoc);
    }
    return { solarWh, loadWh, gridWh, batteryWh, batterySoc };
}
