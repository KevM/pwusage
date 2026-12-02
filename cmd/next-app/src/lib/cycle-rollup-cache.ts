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
// Fallback cache used only outside Next.js (unit tests / CLI scripts) when `unstable_cache` is unavailable.
const fallbackCache = new Map<string, Entry>();

function rehydrateUsageRows(rows: UsageData[]): UsageData[] {
    return rows.map(row => ({
        ...row,
        start: new Date(row.start),
        tariff: row.tariff
            ? { ...row.tariff, updated: new Date(row.tariff.updated) }
            : row.tariff,
    }));
}

/**
 * Memoises the completed-days portion of the cycle rollup, which only changes
 * at site-local midnight or on closed-day writes / tariff re-attribution.
 * Consults Next.js `unstable_cache` directly so `revalidateTag` reaches all
 * warm instances (not only the writer's process), falling back to an in-memory
 * map only when Next.js cache storage is unavailable.
 */
export async function getCachedCycleRollup(
    siteId: string,
    cycleStart: Date,
    siteMidnight: Date,
    load: () => Promise<UsageData[]>,
    versionKey?: string
): Promise<UsageData[]> {
    const rawSiteId = siteId.startsWith('mobile:') ? siteId.slice('mobile:'.length) : siteId;
    const key = `${cycleStart.toISOString()}|${siteMidnight.toISOString()}|${versionKey ?? ''}`;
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
        const hit = fallbackCache.get(siteId);
        if (hit && hit.key === key) return hit.rows;
        const rows = await load();
        fallbackCache.set(siteId, { key, rows });
        return rows;
    }
}

export function clearCycleRollupCacheForSite(siteId: string): void {
    const rawSiteId = siteId.startsWith('mobile:') ? siteId.slice('mobile:'.length) : siteId;
    fallbackCache.delete(rawSiteId);
    fallbackCache.delete(`mobile:${rawSiteId}`);
}

export function invalidateCycleRollupCache(siteId: string): void {
    clearCycleRollupCacheForSite(siteId);
    revalidateCycleRollup(siteId);
}

export function clearCycleRollupCache(): void {
    fallbackCache.clear();
}
