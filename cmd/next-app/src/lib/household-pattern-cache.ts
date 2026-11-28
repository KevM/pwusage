import type { LoadPlanningContext, LoadPlanningSlot } from './load-planning-context';
import type { GridHistory, GridHistorySlot } from './load-planning-grid-history';

export type HouseholdPatternSlot = LoadPlanningSlot & Omit<GridHistorySlot, 'localMinute'>;

export interface HouseholdPattern extends Omit<LoadPlanningContext, 'slots'> {
    gridHistory: Omit<GridHistory, 'slots'>;
    slots: HouseholdPatternSlot[];
}

export interface CachedHouseholdPattern {
    pattern: HouseholdPattern;
    computedAt: string;
}

interface Entry extends CachedHouseholdPattern {
    key: string;
}

const cache = new Map<string, Entry>();

/**
 * Memoises a site's household pattern and its computation timestamp, which is
 * built from complete local days only and so changes at site-local midnight.
 * Cached per running instance, keyed by the history window's end, so a warm
 * instance reads the 28 days of history once per site per day.
 *
 * An unavailable pattern (too little history yet, e.g. while onboarding is still
 * importing) is not kept here: later reads go back to the loader, whose
 * cross-instance cache is invalidated by every closed-day archive write, so new
 * history shows up on every instance. Writes on this instance also drop the
 * site's entry directly via clearHouseholdPatternCacheForSite.
 */
export async function getCachedHouseholdPatternEntry(
    siteId: string,
    historyEnd: Date,
    computedAt: Date,
    load: () => Promise<HouseholdPattern>,
): Promise<CachedHouseholdPattern> {
    const key = historyEnd.toISOString();
    const hit = cache.get(siteId);
    if (hit && hit.key === key) {
        return { pattern: hit.pattern, computedAt: hit.computedAt };
    }

    // Awaited before caching so a failed load is never memoised.
    const pattern = await load();
    const entry: Entry = { key, pattern, computedAt: computedAt.toISOString() };
    if (pattern.availability === 'available') {
        cache.set(siteId, entry);
    } else {
        cache.delete(siteId);
    }
    return { pattern: entry.pattern, computedAt: entry.computedAt };
}

export async function getCachedHouseholdPattern(
    siteId: string,
    historyEnd: Date,
    load: () => Promise<HouseholdPattern>,
): Promise<HouseholdPattern> {
    const entry = await getCachedHouseholdPatternEntry(siteId, historyEnd, new Date(), load);
    return entry.pattern;
}

/** Drops a site's entry after its closed-day history changes on this instance. */
export function clearHouseholdPatternCacheForSite(siteId: string): void {
    cache.delete(siteId);
}

export function clearHouseholdPatternCache(): void {
    cache.clear();
}
