import { beforeEach, describe, expect, it, vi } from 'vitest';

const { storeReads, days, cacheStore } = vi.hoisted(() => ({
  storeReads: vi.fn(),
  days: [] as unknown[],
  cacheStore: new Map<string, { value: unknown; tags: string[] }>(),
}));

vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: () => Promise<unknown>, keyParts: string[], options: { tags: string[] }) => async () => {
      const key = keyParts.join('|');
      const hit = cacheStore.get(key);
      if (hit) return structuredClone(hit.value);
      const value = await fn();
      cacheStore.set(key, { value: structuredClone(value), tags: options.tags });
      return value;
    },
  revalidateTag: (tag: string) => {
    for (const [key, entry] of cacheStore) if (entry.tags.includes(tag)) cacheStore.delete(key);
  },
}));
vi.mock('./db', () => ({ pool: {} }));
vi.mock('./household-pattern-cache', () => ({ clearHouseholdPatternCacheForSite: vi.fn() }));
vi.mock('./prototypes/compact-history-store', () => ({
  CompactHistoryStore: class {
    async readEnergyDays(siteId: string, from: Date, end: Date, changedSince: Date | null, limit: number) {
      storeReads(siteId, from, end, changedSince, limit);
      return (days as EnergyDay[])
        .filter(d => d.dayStart >= from && d.dayStart < end && (!changedSince || (d.fetchedAt !== null && d.fetchedAt > changedSince)))
        .sort((a, b) => +a.dayStart - +b.dayStart)
        .slice(0, limit)
        .map(d => structuredClone(d));
    }
  },
}));

import {
  energyArchiveMonthTag,
  invalidateSettledSolarArchiveCache,
  readEnergyDaysWithSettledCache,
} from './settled-solar-archive-cache';
import { parseSiteLocalDateToMidnight } from './date-utils';
import type { CompactHistoryStore } from './prototypes/compact-history-store';

type EnergyDay = Awaited<ReturnType<CompactHistoryStore['readEnergyDays']>>[number];

const TZ = 'America/Chicago';
const NOW = new Date('2026-11-28T18:00:00Z');
const midnight = (date: string) => parseSiteLocalDateToMidnight(date, TZ);

function dayOf(date: string, fetchedAt: string | null = '2026-12-01T00:00:00Z'): EnergyDay {
  const dayStart = midnight(date);
  return {
    dayStart,
    status: 'complete',
    fetchedAt: fetchedAt ? new Date(fetchedAt) : null,
    expectedSlots: 288,
    samples: [
      { timestamp: dayStart, solarWh: 1.5, loadWh: 2, gridWh: -3, batteryWh: 4, batterySoc: 55.5 },
      { timestamp: new Date(+dayStart + 300000), solarWh: 0, loadWh: 1, gridWh: 1, batteryWh: 0, batterySoc: null },
    ],
  };
}

const read = (over: Partial<Parameters<typeof readEnergyDaysWithSettledCache>[0]> = {}) =>
  readEnergyDaysWithSettledCache({
    siteId: 'site-a',
    timeZone: TZ,
    from: midnight('2026-03-15'),
    end: midnight('2026-11-29'),
    changedSince: null,
    limit: 400,
    now: NOW,
    ...over,
  });

const direct = (from: Date, end: Date, changedSince: Date | null, limit: number) =>
  new (class {
    async go() {
      return (days as EnergyDay[])
        .filter(d => d.dayStart >= from && d.dayStart < end && (!changedSince || (d.fetchedAt !== null && d.fetchedAt > changedSince)))
        .sort((a, b) => +a.dayStart - +b.dayStart)
        .slice(0, limit);
    }
  })().go();

describe('readEnergyDaysWithSettledCache', () => {
  beforeEach(() => {
    storeReads.mockClear();
    cacheStore.clear();
    days.length = 0;
    for (const d of ['2026-03-10', '2026-03-20', '2026-03-31', '2026-04-02', '2026-06-15', '2026-11-10', '2026-11-27']) {
      days.push(dayOf(d, d < '2026-11' ? '2026-05-01T00:00:00Z' : '2026-11-28T00:00:00Z'));
    }
    days.push(dayOf('2026-04-03', null));
  });

  it('returns exactly what readEnergyDays returns for the same window and watermark', async () => {
    for (const [from, end, changedSince, limit] of [
      [midnight('2026-03-01'), midnight('2026-11-29'), null, 400],
      [midnight('2026-03-15'), midnight('2026-11-29'), new Date('2026-05-01T00:00:00Z'), 400],
      [midnight('2026-03-15'), midnight('2026-11-29'), new Date('2026-04-30T00:00:00Z'), 4],
      [midnight('2026-03-15'), midnight('2026-07-01'), null, 3],
      [midnight('2026-03-01'), midnight('2026-11-29'), new Date('2026-11-28T00:00:00Z'), 400],
    ] as [Date, Date, Date | null, number][]) {
      cacheStore.clear();
      expect(await read({ from, end, changedSince, limit })).toEqual(await direct(from, end, changedSince, limit));
      // A second, cache-warm read still matches.
      expect(await read({ from, end, changedSince, limit })).toEqual(await direct(from, end, changedSince, limit));
    }
  });

  it('serves a changedSince read with exactly one store call and never touches cached months', async () => {
    const changedSince = new Date('2026-05-01T00:00:00Z');
    const from = midnight('2026-03-01');
    const end = midnight('2026-11-29');
    await read({ from, end: midnight('2026-04-01') }); // warm one month
    storeReads.mockClear();
    const sizeBefore = cacheStore.size;
    await read({ from, end, changedSince, limit: 50 });
    expect(storeReads).toHaveBeenCalledTimes(1);
    expect(storeReads).toHaveBeenCalledWith('site-a', from, end, changedSince, 50);
    expect(cacheStore.size).toBe(sizeBefore);
  });

  it('reads a settled month once across two calls', async () => {
    const window = { from: midnight('2026-03-01'), end: midnight('2026-04-01') };
    await read(window);
    await read(window);
    expect(storeReads).toHaveBeenCalledTimes(1);
    expect([...cacheStore.values()][0]?.tags).toEqual(['energy-archive:site-a', energyArchiveMonthTag('site-a', '2026-03')]);
  });

  it('reads unsettled months directly every time, pushing the watermark and limit down', async () => {
    const changedSince = new Date('2026-11-01T00:00:00Z');
    await read({ from: midnight('2026-11-01'), end: midnight('2026-11-29'), changedSince, limit: 5 });
    await read({ from: midnight('2026-11-01'), end: midnight('2026-11-29'), changedSince, limit: 5 });
    expect(storeReads).toHaveBeenCalledTimes(2);
    expect(storeReads).toHaveBeenCalledWith('site-a', midnight('2026-11-01'), midnight('2026-11-29'), changedSince, 5);
  });

  it('invalidation re-reads the month', async () => {
    const window = { from: midnight('2026-03-01'), end: midnight('2026-04-01') };
    await read(window);
    invalidateSettledSolarArchiveCache('site-a', '2026-04');
    await read(window);
    expect(storeReads).toHaveBeenCalledTimes(1);
    invalidateSettledSolarArchiveCache('site-a', '2026-03');
    await read(window);
    expect(storeReads).toHaveBeenCalledTimes(2);
    invalidateSettledSolarArchiveCache('site-a');
    await read(window);
    expect(storeReads).toHaveBeenCalledTimes(3);
  });

  it('bypasses the cache for an injected store', async () => {
    const store = { readEnergyDays: vi.fn().mockResolvedValue([]) } as unknown as CompactHistoryStore;
    await read({ from: midnight('2026-03-01'), end: midnight('2026-04-01'), store });
    expect(cacheStore.size).toBe(0);
    expect(store.readEnergyDays).toHaveBeenCalledTimes(1);
  });
});
