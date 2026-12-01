import { beforeEach, describe, expect, it, vi } from 'vitest';

const { energyReads, solarReads, days, unstableCache, readGate } = vi.hoisted(() => ({
  energyReads: vi.fn(),
  solarReads: vi.fn(),
  days: [] as unknown[],
  unstableCache: vi.fn(),
  /** Runs inside every store read, before it answers; lets a test fail one. */
  readGate: { current: null as null | (() => Promise<void>) },
}));

// History reads never go through the data cache: R2 is the cheap source for settled months now.
vi.mock('next/cache', () => ({ unstable_cache: unstableCache, revalidateTag: vi.fn() }));
vi.mock('./db', () => ({ pool: {} }));
vi.mock('./household-pattern-cache', () => ({ clearHouseholdPatternCacheForSite: vi.fn() }));
vi.mock('./prototypes/compact-history-store', () => {
  const select = (from: Date, end: Date, changedSince: Date | null, limit: number) =>
    (days as EnergyDay[])
      .filter(d => d.dayStart >= from && d.dayStart < end && (!changedSince || (d.fetchedAt !== null && d.fetchedAt > changedSince)))
      .sort((a, b) => +a.dayStart - +b.dayStart)
      .slice(0, limit)
      .map(d => structuredClone(d));
  return {
    CompactHistoryStore: class {
      async readEnergyDays(siteId: string, from: Date, end: Date, changedSince: Date | null, limit: number, stats?: unknown) {
        energyReads(siteId, from, end, changedSince, limit, stats);
        if (readGate.current) await readGate.current();
        return select(from, end, changedSince, limit);
      }
      async readSolarDays(siteId: string, from: Date, end: Date, changedSince: Date | null, limit: number, stats?: unknown) {
        solarReads(siteId, from, end, changedSince, limit, stats);
        if (readGate.current) await readGate.current();
        return select(from, end, changedSince, limit).map(d => ({ ...d, samples: d.samples.map(s => ({ timestamp: s.timestamp, solarWh: s.solarWh })) }));
      }
    },
  };
});

import { readEnergyDaysWithSettledCache, readSolarDaysWithSettledCache } from './settled-solar-archive-cache';
import { newHistoryReadStats } from './history-read-stats';
import { ArchiveReadError } from './history-archive/object-store';
import { addDaysInSiteTimezone, formatSiteDate, parseSiteLocalDateToMidnight } from './date-utils';
import type { CompactHistoryStore } from './prototypes/compact-history-store';

type EnergyDay = Awaited<ReturnType<CompactHistoryStore['readEnergyDays']>>[number];

const TZ = 'America/Chicago';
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
    ...over,
  });

const direct = (from: Date, end: Date, changedSince: Date | null, limit: number) =>
  (days as EnergyDay[])
    .filter(d => d.dayStart >= from && d.dayStart < end && (!changedSince || (d.fetchedAt !== null && d.fetchedAt > changedSince)))
    .sort((a, b) => +a.dayStart - +b.dayStart)
    .slice(0, limit);

beforeEach(() => {
  energyReads.mockClear();
  solarReads.mockClear();
  unstableCache.mockClear();
  readGate.current = null;
  days.length = 0;
  for (const d of ['2026-03-10', '2026-03-20', '2026-03-31', '2026-04-02', '2026-06-15', '2026-11-10', '2026-11-27']) {
    days.push(dayOf(d, d < '2026-11' ? '2026-05-01T00:00:00Z' : '2026-11-28T00:00:00Z'));
  }
  days.push(dayOf('2026-04-03', null));
});

describe('readEnergyDaysWithSettledCache', () => {
  it('returns exactly what readEnergyDays returns for the same window and watermark, oldest first', async () => {
    for (const [from, end, changedSince, limit] of [
      [midnight('2026-03-01'), midnight('2026-11-29'), null, 400],
      [midnight('2026-03-15'), midnight('2026-11-29'), new Date('2026-05-01T00:00:00Z'), 400],
      [midnight('2026-03-15'), midnight('2026-11-29'), new Date('2026-04-30T00:00:00Z'), 4],
      [midnight('2026-03-15'), midnight('2026-07-01'), null, 3],
      [midnight('2026-03-01'), midnight('2026-11-29'), new Date('2026-11-28T00:00:00Z'), 400],
    ] as [Date, Date, Date | null, number][]) {
      expect(await read({ from, end, changedSince, limit })).toEqual(direct(from, end, changedSince, limit));
    }
  });

  it('reads a multi-year range with one store read and never touches the data cache', async () => {
    const from = midnight('2023-11-01');
    const end = midnight('2026-11-29');
    const stats = newHistoryReadStats();
    await read({ from, end, limit: 1200, stats });
    // One Postgres query; the store then fetches each archive object's days in coalesced ranged GETs.
    expect(energyReads).toHaveBeenCalledExactlyOnceWith('site-a', from, end, null, 1200, stats);
    await read({ from, end, changedSince: new Date('2026-05-01T00:00:00Z'), limit: 50 });
    expect(energyReads).toHaveBeenCalledTimes(2);
    expect(unstableCache).not.toHaveBeenCalled();
  });

  it('reads through an injected store', async () => {
    const store = { readEnergyDays: vi.fn().mockResolvedValue([]) } as unknown as CompactHistoryStore;
    await read({ from: midnight('2026-03-01'), end: midnight('2026-04-01'), store });
    expect(store.readEnergyDays).toHaveBeenCalledTimes(1);
    expect(energyReads).not.toHaveBeenCalled();
  });

  it('fails the whole read when an archived day cannot be read, never returning it as empty', async () => {
    readGate.current = async () => { throw new ArchiveReadError('r2 down'); };
    await expect(read({ from: midnight('2026-03-01'), end: midnight('2026-11-29') })).rejects.toBeInstanceOf(ArchiveReadError);
  });

  it('rejects an invalid limit', async () => {
    await expect(read({ limit: 0 })).rejects.toThrow();
    await expect(read({ limit: Number.POSITIVE_INFINITY })).rejects.toThrow();
  });
});

describe('readSolarDaysWithSettledCache', () => {
  it('reads every day of a site-local range with one store read, oldest first', async () => {
    const stats = newHistoryReadStats();
    const result = await readSolarDaysWithSettledCache({ siteId: 'site-a', timeZone: TZ, fromDay: '2026-03-01', endDay: '2026-11-29', stats });
    expect(solarReads).toHaveBeenCalledTimes(1);
    const [siteId, from, end, changedSince, limit, passedStats] = solarReads.mock.calls[0] as [string, Date, Date, null, number, unknown];
    expect([siteId, from, end, changedSince, passedStats]).toEqual(['site-a', midnight('2026-03-01'), midnight('2026-11-29'), null, stats]);
    expect(result.map(d => formatSiteDate(d.dayStart, TZ))).toEqual(direct(from, end, null, 1000).map(d => formatSiteDate(d.dayStart, TZ)));
    expect(unstableCache).not.toHaveBeenCalled();
    // The limit never cuts a day off the range, DST days included.
    expect(limit).toBeGreaterThanOrEqual(273);
  });

  it('never truncates a long range', async () => {
    days.length = 0;
    let cursor = midnight('2023-01-01');
    while (cursor < midnight('2026-11-29')) {
      days.push(dayOf(formatSiteDate(cursor, TZ)));
      cursor = addDaysInSiteTimezone(cursor, 1, TZ);
    }
    const result = await readSolarDaysWithSettledCache({ siteId: 'site-a', timeZone: TZ, fromDay: '2023-01-01', endDay: '2026-11-29' });
    expect(result).toHaveLength(days.length);
  });

  it('returns nothing for an empty range without reading', async () => {
    expect(await readSolarDaysWithSettledCache({ siteId: 'site-a', timeZone: TZ, fromDay: '2026-03-01', endDay: '2026-03-01' })).toEqual([]);
    expect(solarReads).not.toHaveBeenCalled();
  });

  it('fails loudly on an archive read failure', async () => {
    readGate.current = async () => { throw new ArchiveReadError('checksum mismatch'); };
    await expect(readSolarDaysWithSettledCache({ siteId: 'site-a', timeZone: TZ, fromDay: '2026-03-01', endDay: '2026-11-29' }))
      .rejects.toBeInstanceOf(ArchiveReadError);
  });
});
