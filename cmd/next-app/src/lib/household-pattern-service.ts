import { Temporal } from '@js-temporal/polyfill';
import type { EnergyData } from './db-types';
import { createEnergyRepo } from './energy-repo-factory';
import {
    getCachedHouseholdPatternEntry,
    type CachedHouseholdPattern,
    type HouseholdPattern,
} from './household-pattern-cache';
import { buildLoadPlanningContext } from './load-planning-context';
import { buildGridHistory, GRID_HISTORY_DAYS } from './load-planning-grid-history';
import type { SmartShiftPlanningContextDTO } from './smart-shift-wasm';

/**
 * The 14-day home/battery pattern and the 28-day grid history share one
 * read: `buildLoadPlanningContext` ignores rows before its own window.
 */
export function buildHouseholdPattern(
    rows: EnergyData[],
    timeZone: string,
    asOf: Date,
): HouseholdPattern {
    const context = buildLoadPlanningContext(rows, timeZone, asOf);
    const { slots: gridSlots, ...gridHistory } = buildGridHistory(rows, timeZone, asOf, GRID_HISTORY_DAYS);
    const gridByMinute = new Map(gridSlots.map((slot) => [slot.localMinute, slot]));
    return {
        ...context,
        gridHistory,
        slots: context.slots.map((slot) => {
            const grid = gridByMinute.get(slot.localMinute);
            return {
                ...slot,
                gridNetExportKw: grid?.gridNetExportKw ?? null,
                cautiousGridNetExportKw: grid?.cautiousGridNetExportKw ?? null,
                solarKw: grid?.solarKw ?? null,
            };
        }),
    };
}

/**
 * Load (and memoise per site-local day) the 28-day household pattern for a site.
 * Returns both the pattern and the ISO timestamp when it was actually computed.
 */
export async function loadHouseholdPatternForSite(
    site: { id: string; timezone: string },
    now: Date = new Date(),
): Promise<CachedHouseholdPattern> {
    const historyEndDate = Temporal.Instant.from(now.toISOString())
        .toZonedDateTimeISO(site.timezone)
        .toPlainDate();
    const historyStartDate = historyEndDate.subtract({ days: GRID_HISTORY_DAYS });
    const historyEnd = new Date(historyEndDate.toZonedDateTime({ timeZone: site.timezone }).epochMilliseconds);
    const historyStart = new Date(historyStartDate.toZonedDateTime({ timeZone: site.timezone }).epochMilliseconds);

    return getCachedHouseholdPatternEntry(site.id, historyEnd, now, async () => {
        const rows = await createEnergyRepo(site.timezone).getRawEnergyData(site.id, historyStart, historyEnd);
        return buildHouseholdPattern(rows, site.timezone, now);
    });
}

/**
 * Map a `HouseholdPattern` into the Wasm `SmartShiftPlanningContextDTO`,
 * returning `null` whenever `pattern.availability !== 'available'`.
 */
export function toPlanningContextDTO(
    pattern: HouseholdPattern,
    timeZone: string,
    computedAtSec: number,
): SmartShiftPlanningContextDTO | null {
    if (pattern.availability !== 'available') {
        return null;
    }
    return {
        timeZone,
        asOf: computedAtSec,
        slots: pattern.slots.map((slot) => ({
            localMinute: slot.localMinute,
            homeKw: slot.homeKw,
            batteryNetChargeKw: slot.batteryNetChargeKw,
            gridNetExportKw: slot.gridNetExportKw,
            cautiousGridNetExportKw: slot.cautiousGridNetExportKw,
        })),
    };
}
