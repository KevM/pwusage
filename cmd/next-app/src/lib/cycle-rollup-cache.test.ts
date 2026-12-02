import { beforeEach, describe, expect, it, vi } from 'vitest';

const { dataCacheStore, taggedKeys, revalidateTagMock, unstableCacheImpl } = vi.hoisted(() => {
    const dataCacheStore = new Map<string, string>();
    const taggedKeys = new Map<string, Set<string>>();
    const revalidateTagMock = vi.fn((tag: string) => {
        for (const key of taggedKeys.get(tag) ?? []) {
            dataCacheStore.delete(key);
        }
        taggedKeys.delete(tag);
    });
    const unstableCacheImpl = vi.fn(
        <T>(fn: () => Promise<T>, keyParts: string[], options?: { tags?: string[] }) =>
            async () => {
                const key = JSON.stringify(keyParts);
                for (const tag of options?.tags ?? []) {
                    let set = taggedKeys.get(tag);
                    if (!set) {
                        set = new Set();
                        taggedKeys.set(tag, set);
                    }
                    set.add(key);
                }
                const hit = dataCacheStore.get(key);
                if (hit !== undefined) {
                    return JSON.parse(hit) as T;
                }
                const fresh = await fn();
                dataCacheStore.set(key, JSON.stringify(fresh));
                return fresh;
            },
    );
    return { dataCacheStore, taggedKeys, revalidateTagMock, unstableCacheImpl };
});

vi.mock('next/cache', () => ({
    unstable_cache: unstableCacheImpl,
    revalidateTag: revalidateTagMock,
}));

import {
    clearCycleRollupCache,
    getCachedCycleRollup,
    invalidateCycleRollupCache,
} from './cycle-rollup-cache';
import { invalidateClosedDayDerivedCaches } from './history-day-reads';
import type { UsageData } from './energy-repo';

const CYCLE_START = new Date('2026-08-16T07:00:00Z');
const MIDNIGHT = new Date('2026-08-24T07:00:00Z');
const NEXT_MIDNIGHT = new Date('2026-08-25T07:00:00Z');

const rows: UsageData[] = [
    {
        start: CYCLE_START,
        homeUsage: 10,
        gridUsage: 4,
        solarProduction: 8,
        batteryChange: 2,
        tariff: {
            id: 1,
            site_id: 's1',
            name: 'TOU',
            updated: new Date('2026-08-01T00:00:00Z'),
        },
        touName: 'Peak',
        cost: 1.5,
    },
];

beforeEach(() => {
    clearCycleRollupCache();
    dataCacheStore.clear();
    taggedKeys.clear();
    revalidateTagMock.mockClear();
    unstableCacheImpl.mockClear();
});

describe('getCachedCycleRollup', () => {
    it('loads once and reuses the result for the same day', async () => {
        const load = vi.fn().mockResolvedValue(rows);
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load);
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('reloads when the day boundary moves', async () => {
        const load = vi.fn().mockResolvedValue(rows);
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load);
        await getCachedCycleRollup('s1', CYCLE_START, NEXT_MIDNIGHT, load);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('caches per site', async () => {
        const load = vi.fn().mockResolvedValue(rows);
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load);
        await getCachedCycleRollup('s2', CYCLE_START, MIDNIGHT, load);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('does not cache a rejected load', async () => {
        const failing = vi.fn().mockRejectedValue(new Error('db down'));
        await expect(getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, failing)).rejects.toThrow('db down');
        const ok = vi.fn().mockResolvedValue(rows);
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, ok);
        expect(ok).toHaveBeenCalledTimes(1);
    });

    it('reloads when the version key changes mid-day', async () => {
        const load = vi.fn().mockResolvedValue(rows);
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load, 'v1');
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load, 'v2');
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('serves cold instances from unstable_cache and rehydrates Date fields', async () => {
        const load = vi.fn().mockResolvedValue(rows);
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load, 'v1');
        expect(load).toHaveBeenCalledTimes(1);

        // Simulate a cold serverless instance (empty L1)
        clearCycleRollupCache();
        const cached = await getCachedCycleRollup('mobile:s1', CYCLE_START, MIDNIGHT, load, 'v1');
        expect(load).toHaveBeenCalledTimes(1);
        expect(cached[0].start).toBeInstanceOf(Date);
        expect(cached[0].start.toISOString()).toBe(CYCLE_START.toISOString());
        expect(cached[0].tariff.updated).toBeInstanceOf(Date);
        expect(cached[0].tariff.updated.toISOString()).toBe('2026-08-01T00:00:00.000Z');
    });

    it('invalidates both L1 and Data Cache tag on closed-day writes and re-attribution', async () => {
        const load = vi.fn().mockResolvedValue(rows);
        await getCachedCycleRollup('mobile:s1', CYCLE_START, MIDNIGHT, load, 'v1');
        await getCachedCycleRollup('s2', CYCLE_START, MIDNIGHT, load, 'v1');
        expect(load).toHaveBeenCalledTimes(2);

        invalidateCycleRollupCache('s1');
        expect(revalidateTagMock).toHaveBeenCalledWith('cycle-rollup:s1', { expire: 0 });

        await getCachedCycleRollup('mobile:s1', CYCLE_START, MIDNIGHT, load, 'v1');
        await getCachedCycleRollup('s2', CYCLE_START, MIDNIGHT, load, 'v1');
        expect(load).toHaveBeenCalledTimes(3);

        invalidateClosedDayDerivedCaches('s1');
        expect(revalidateTagMock).toHaveBeenCalledWith('cycle-rollup:s1', { expire: 0 });
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load, 'v1');
        expect(load).toHaveBeenCalledTimes(4);
    });

    it('invalidates warm instances via Data Cache tag even without local L1 clear', async () => {
        const load = vi.fn().mockResolvedValue(rows);
        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load);
        expect(load).toHaveBeenCalledTimes(1);

        // Simulate another instance calling revalidateTag('cycle-rollup:s1') without clearing this process.
        revalidateTagMock('cycle-rollup:s1');

        await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('falls back to direct load when Next.js cache storage is unavailable', async () => {
        unstableCacheImpl.mockImplementationOnce(() => async () => {
            throw new Error('incrementalCache missing');
        });
        const load = vi.fn().mockResolvedValue(rows);
        const result = await getCachedCycleRollup('s1', CYCLE_START, MIDNIGHT, load, 'v1');
        expect(result).toEqual(rows);
        expect(load).toHaveBeenCalledTimes(1);
    });
});
