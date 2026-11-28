import { Temporal } from '@js-temporal/polyfill';
import { unstable_cache } from 'next/cache';
import type { EnergyData } from './db-types';
import { createEnergyRepo } from './energy-repo-factory';
import {
    getCachedHouseholdPatternEntry,
    type CachedHouseholdPattern,
    type HouseholdPattern,
} from './household-pattern-cache';
import { buildLoadPlanningContext } from './load-planning-context';
import { buildGridHistory, GRID_HISTORY_DAYS } from './load-planning-grid-history';
import { householdPatternTag, isNextCacheUnavailableError } from './settled-solar-archive-cache';
import type { SmartShiftPlanningContextDTO } from './smart-shift-wasm';

const HOUSEHOLD_PATTERN_REVALIDATE_SECONDS = 60 * 60 * 26;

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

async function computeHouseholdPatternDirect(
    siteId: string,
    timeZone: string,
    historyStartIso: string,
    historyEndIso: string,
): Promise<HouseholdPattern> {
    const historyStart = new Date(historyStartIso);
    const historyEnd = new Date(historyEndIso);
    const rows = await createEnergyRepo(timeZone).getRawEnergyData(siteId, historyStart, historyEnd);
    return buildHouseholdPattern(rows, timeZone, historyEnd);
}

async function loadHouseholdPatternCrossInstance(
    siteId: string,
    timeZone: string,
    historyEndDateStr: string,
    historyStartIso: string,
    historyEndIso: string,
): Promise<HouseholdPattern> {
    const loader = unstable_cache(
        async () =>
            computeHouseholdPatternDirect(siteId, timeZone, historyStartIso, historyEndIso),
        ['household-pattern', siteId, timeZone, historyEndDateStr],
        {
            tags: [householdPatternTag(siteId)],
            revalidate: HOUSEHOLD_PATTERN_REVALIDATE_SECONDS,
        },
    );
    try {
        return await loader();
    } catch (error) {
        if (!isNextCacheUnavailableError(error)) throw error;
        return computeHouseholdPatternDirect(siteId, timeZone, historyStartIso, historyEndIso);
    }
}

/**
 * Load (and memoise per site-local day) the 28-day household pattern for a site.
 * Uses an in-memory L1 cache backed by Next.js `unstable_cache` across cold starts
 * (invalidated on past-day archive writes), so completed days are read from Postgres
 * at most once per site per day.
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

    return getCachedHouseholdPatternEntry(site.id, historyEnd, now, () =>
        loadHouseholdPatternCrossInstance(
            site.id,
            site.timezone,
            historyEndDate.toString(),
            historyStart.toISOString(),
            historyEnd.toISOString(),
        ),
    );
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
