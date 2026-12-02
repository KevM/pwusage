import { unstable_cache } from 'next/cache';
import type { UsageData } from './energy-repo';
import {
    cycleRollupTag,
    isNextCacheUnavailableError,
    revalidateCycleRollup,
} from './next-cache-utils';

interface Entry {
    key: string;
    rows: UsageData[];
}

const CYCLE_ROLLUP_REVALIDATE_SECONDS = 60 * 60 * 26;
const cache = new Map<string, Entry>();

function rehydrateUsageRows(rows: UsageData[]): UsageData[] {
    return rows.map(row => ({
        ...row,
        start: new Date(row.start),
        tariff: row.tariff
            ? { ...row.tariff, updated: new Date(row.tariff.updated) }
            : row.tariff,
    }));
}

async function loadCycleRollupCrossInstance(
    siteId: string,
    cycleStart: Date,
    siteMidnight: Date,
    load: () => Promise<UsageData[]>,
    versionKey?: string,
): Promise<UsageData[]> {
    const rawSiteId = siteId.startsWith('mobile:') ? siteId.slice('mobile:'.length) : siteId;
    const loader = unstable_cache(
        async () => load(),
        ['cycle-rollup', rawSiteId, cycleStart.toISOString(), siteMidnight.toISOString(), versionKey ?? ''],
        {
            tags: [cycleRollupTag(rawSiteId)],
            revalidate: CYCLE_ROLLUP_REVALIDATE_SECONDS,
        },
    );
    try {
        return rehydrateUsageRows(await loader());
    } catch (error) {
        if (!isNextCacheUnavailableError(error)) throw error;
        return load();
    }
}

/**
 * Memoises the completed-days portion of the cycle rollup, which only changes
 * at site-local midnight. Uses an in-memory L1 cache backed by Next.js
 * `unstable_cache` across cold starts (invalidated on closed-day writes and
 * tariff re-attribution).
 */
export async function getCachedCycleRollup(
    siteId: string,
    cycleStart: Date,
    siteMidnight: Date,
    load: () => Promise<UsageData[]>,
    versionKey?: string
): Promise<UsageData[]> {
    const key = `${cycleStart.toISOString()}|${siteMidnight.toISOString()}|${versionKey ?? ''}`;
    const hit = cache.get(siteId);
    if (hit && hit.key === key) return hit.rows;

    // Awaited before caching so a failed load is never memoised.
    const rows = await loadCycleRollupCrossInstance(siteId, cycleStart, siteMidnight, load, versionKey);
    cache.set(siteId, { key, rows });
    return rows;
}

export function clearCycleRollupCacheForSite(siteId: string): void {
    const rawSiteId = siteId.startsWith('mobile:') ? siteId.slice('mobile:'.length) : siteId;
    cache.delete(rawSiteId);
    cache.delete(`mobile:${rawSiteId}`);
}

export function invalidateCycleRollupCache(siteId: string): void {
    clearCycleRollupCacheForSite(siteId);
    revalidateCycleRollup(siteId);
}

export function clearCycleRollupCache(): void {
    cache.clear();
}
