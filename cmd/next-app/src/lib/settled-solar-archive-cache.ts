import { revalidateTag, unstable_cache } from 'next/cache';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight, parseSiteLocalDateToMidnight } from './date-utils';
import { pool } from './db';
import { clearHouseholdPatternCacheForSite } from './household-pattern-cache';
import { CompactHistoryStore, type EnergyHistoryDay, type SolarHistoryDay } from './prototypes/compact-history-store';
import { DAY_GAP_HEAL_DAYS, type DayRecordStatus } from './prototypes/day-attribution';
import type { HistoryReadStats } from './history-read-stats';

interface CachedEnergyDay {
  dayStartMs: number;
  status: DayRecordStatus;
  fetchedAtMs: number | null;
  expectedSlots: number;
  samples: Array<{ t: number; s: number; l: number; g: number; b: number; c: number | null }>;
}

interface CachedSolarDay {
  dayStartMs: number;
  status: DayRecordStatus;
  fetchedAtMs: number | null;
  expectedSlots: number;
  samples: Array<{ t: number; s: number }>;
}

const DAY_MS = 86_400_000;
const MONTH_READ_LIMIT = 40;
/**
 * Month slices read at once. Each settled-month cache hit is a network round trip to the data cache,
 * so a sequential walk over a multi-year history waits ~37 of them back to back. A miss or an unsettled
 * month is a Postgres query (pool max 5 per instance; extra reads queue there) plus R2 range reads.
 */
const MONTH_READ_CONCURRENCY = 6;

export function solarArchiveSiteTag(siteId: string): string {
  return `solar-archive:${siteId}`;
}

export function solarArchiveMonthTag(siteId: string, yyyyMm: string): string {
  return `solar-archive:${siteId}:${yyyyMm}`;
}

export function energyArchiveSiteTag(siteId: string): string {
  return `energy-archive:${siteId}`;
}

export function energyArchiveMonthTag(siteId: string, yyyyMm: string): string {
  return `energy-archive:${siteId}:${yyyyMm}`;
}

export function solarActualsClosedTag(siteId: string): string {
  return `solar-actuals-closed:${siteId}`;
}

export function householdPatternTag(siteId: string): string {
  return `household-pattern:${siteId}`;
}

/** Drops the cached settled months (solar and energy variants) of a site, or of one `YYYY-MM` month. */
export function invalidateSettledSolarArchiveCache(siteId: string, yyyyMm?: string): void {
  try {
    revalidateTag(yyyyMm ? solarArchiveMonthTag(siteId, yyyyMm) : solarArchiveSiteTag(siteId), { expire: 0 });
    revalidateTag(yyyyMm ? energyArchiveMonthTag(siteId, yyyyMm) : energyArchiveSiteTag(siteId), { expire: 0 });
  } catch {
    // No-op outside Next.js request/cache context (e.g. Vitest or CLI scripts).
  }
}

export function invalidateClosedDayDerivedCaches(siteId: string): void {
  // The in-memory household pattern sits in front of the tagged cache, so it must go too.
  clearHouseholdPatternCacheForSite(siteId);
  try {
    revalidateTag(solarActualsClosedTag(siteId), { expire: 0 });
    revalidateTag(householdPatternTag(siteId), { expire: 0 });
  } catch {
    // No-op outside Next.js request/cache context (e.g. Vitest or CLI scripts).
  }
}

/** One cached flavour of a day-record read; the month loop and cache plumbing are shared. */
interface MonthKind<Day, Cached> {
  cacheKey: string;
  siteTag: (siteId: string) => string;
  monthTag: (siteId: string, yyyyMm: string) => string;
  read: (
    store: CompactHistoryStore, siteId: string, from: Date, end: Date, changedSince: Date | null, limit: number,
    stats?: HistoryReadStats,
  ) => Promise<Day[]>;
  serialize: (days: Day[]) => Cached[];
  deserialize: (rows: Cached[]) => Day[];
}

const solarKind: MonthKind<SolarHistoryDay, CachedSolarDay> = {
  cacheKey: 'settled-solar-archive-month',
  siteTag: solarArchiveSiteTag,
  monthTag: solarArchiveMonthTag,
  read: (store, siteId, from, end, changedSince, limit, stats) => store.readSolarDays(siteId, from, end, changedSince, limit, stats),
  serialize: rows =>
    rows.map(row => ({
      dayStartMs: row.dayStart.getTime(),
      status: row.status,
      fetchedAtMs: row.fetchedAt ? row.fetchedAt.getTime() : null,
      expectedSlots: row.expectedSlots,
      samples: row.samples.map(sample => ({ t: sample.timestamp.getTime(), s: sample.solarWh })),
    })),
  deserialize: rows =>
    rows.map(row => ({
      dayStart: new Date(row.dayStartMs),
      status: row.status,
      fetchedAt: row.fetchedAtMs === null ? null : new Date(row.fetchedAtMs),
      expectedSlots: row.expectedSlots,
      samples: row.samples.map(sample => ({ timestamp: new Date(sample.t), solarWh: sample.s })),
    })),
};

const energyKind: MonthKind<EnergyHistoryDay, CachedEnergyDay> = {
  cacheKey: 'settled-energy-archive-month',
  siteTag: energyArchiveSiteTag,
  monthTag: energyArchiveMonthTag,
  read: (store, siteId, from, end, changedSince, limit, stats) => store.readEnergyDays(siteId, from, end, changedSince, limit, stats),
  serialize: rows =>
    rows.map(row => ({
      dayStartMs: row.dayStart.getTime(),
      status: row.status,
      fetchedAtMs: row.fetchedAt ? row.fetchedAt.getTime() : null,
      expectedSlots: row.expectedSlots,
      samples: row.samples.map(sample => ({
        t: sample.timestamp.getTime(),
        s: sample.solarWh,
        l: sample.loadWh,
        g: sample.gridWh,
        b: sample.batteryWh,
        c: sample.batterySoc,
      })),
    })),
  deserialize: rows =>
    rows.map(row => ({
      dayStart: new Date(row.dayStartMs),
      status: row.status,
      fetchedAt: row.fetchedAtMs === null ? null : new Date(row.fetchedAtMs),
      expectedSlots: row.expectedSlots,
      samples: row.samples.map(sample => ({
        timestamp: new Date(sample.t),
        solarWh: sample.s,
        loadWh: sample.l,
        gridWh: sample.g,
        batteryWh: sample.b,
        batterySoc: sample.c,
      })),
    })),
};

function nextMonthYyyyMm(yyyyMm: string): string {
  const [yearStr, monthStr] = yyyyMm.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (month === 12) {
    return `${year + 1}-01`;
  }
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

async function readSettledMonthCached<Day, Cached>(
  kind: MonthKind<Day, Cached>,
  siteId: string,
  yyyyMm: string,
  fromIso: string,
  endIso: string,
  stats?: HistoryReadStats,
): Promise<Cached[]> {
  let missed = false;
  const loader = unstable_cache(
    async () => {
      missed = true;
      const store = new CompactHistoryStore(pool);
      const rows = await kind.read(store, siteId, new Date(fromIso), new Date(endIso), null, MONTH_READ_LIMIT, stats);
      return kind.serialize(rows);
    },
    [kind.cacheKey, siteId, yyyyMm, fromIso, endIso],
    {
      tags: [kind.siteTag(siteId), kind.monthTag(siteId, yyyyMm)],
      revalidate: 60 * 60 * 24 * 30,
    },
  );
  const cached = await loader();
  if (stats) {
    if (missed) stats.cacheMisses++;
    else stats.cacheHits++;
  }
  return cached;
}

export function isNextCacheUnavailableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /incrementalCache|staticGenerationAsyncStorage|headers|workUnitAsyncStorage/i.test(error.message);
}

/** Runs `fn` over `items` with at most `concurrency` in flight; results keep the input order. Rejects on the first failure. */
export async function mapWithConcurrency<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

interface MonthSlice {
  yyyyMm: string;
  start: Date;
  end: Date;
  /** A whole calendar month that ended before the gap-heal window, so it can be cached. */
  wholeSettled: boolean;
}

/** The calendar-month slices of `[rangeStart, rangeEnd)` in site-local time, oldest first. */
function monthSlices(timeZone: string, rangeStart: Date, rangeEnd: Date, settledCutoff: Date): MonthSlice[] {
  const slices: MonthSlice[] = [];
  let cursorMonth = formatSiteDate(rangeStart, timeZone).slice(0, 7);
  const lastMonth = formatSiteDate(addDaysInSiteTimezone(rangeEnd, -1, timeZone), timeZone).slice(0, 7);
  while (cursorMonth <= lastMonth) {
    const monthStart = parseSiteLocalDateToMidnight(`${cursorMonth}-01`, timeZone);
    const nextMonth = nextMonthYyyyMm(cursorMonth);
    const monthEnd = parseSiteLocalDateToMidnight(`${nextMonth}-01`, timeZone);
    const start = monthStart > rangeStart ? monthStart : rangeStart;
    const end = monthEnd < rangeEnd ? monthEnd : rangeEnd;
    if (start < end) {
      slices.push({
        yyyyMm: cursorMonth, start, end,
        wholeSettled: +start === +monthStart && +end === +monthEnd && +monthEnd <= +settledCutoff,
      });
    }
    cursorMonth = nextMonth;
  }
  return slices;
}

/**
 * Reads days in `[rangeStart, rangeEnd)` month by month, up to `MONTH_READ_CONCURRENCY` months at once,
 * and returns them oldest first. Whole settled past calendar months (older than the gap-heal window) go
 * through `unstable_cache` as full months; every other slice reads straight from Postgres with
 * `changedSince`/`limit` pushed down. Every month in the range is read; callers trim to `limit`
 * (their ranges already match their limits). Any month failing (an R2 read included) fails the read.
 */
async function readMonths<Day, Cached>(
  kind: MonthKind<Day, Cached>,
  params: {
    siteId: string;
    timeZone: string;
    rangeStart: Date;
    rangeEnd: Date;
    changedSince: Date | null;
    limit: number;
    now?: Date;
    store?: CompactHistoryStore;
    stats?: HistoryReadStats;
  },
): Promise<Day[]> {
  const { siteId, timeZone, rangeStart, rangeEnd, changedSince, limit, stats } = params;
  if (rangeStart >= rangeEnd) return [];

  const now = params.now ?? new Date();
  const store = params.store ?? new CompactHistoryStore(pool);
  const settledCutoff = getSiteMidnight(new Date(now.getTime() - DAY_GAP_HEAL_DAYS * DAY_MS), timeZone);
  const slices = monthSlices(timeZone, rangeStart, rangeEnd, settledCutoff);
  if (stats) stats.months += slices.length;

  const months = await mapWithConcurrency(slices, MONTH_READ_CONCURRENCY, async slice => {
    const readDirect = () => {
      if (stats) stats.directReads++;
      return kind.read(store, siteId, slice.start, slice.end, changedSince, Math.min(limit, MONTH_READ_LIMIT), stats);
    };
    if (!slice.wholeSettled || params.store) return readDirect();
    try {
      const cached = await readSettledMonthCached(kind, siteId, slice.yyyyMm, slice.start.toISOString(), slice.end.toISOString(), stats);
      return kind.deserialize(cached);
    } catch (error) {
      if (!isNextCacheUnavailableError(error)) throw error;
      return readDirect();
    }
  });
  return months.flat();
}

/**
 * Reads solar days in `[fromDay, endDay)` (site-local `YYYY-MM-DD` strings).
 * Fully settled past calendar months (older than the gap-heal window) are read
 * through Next.js `unstable_cache`; unsettled months read directly from Postgres.
 */
export async function readSolarDaysWithSettledCache(params: {
  siteId: string;
  timeZone: string;
  fromDay: string;
  endDay: string;
  now?: Date;
  store?: CompactHistoryStore;
  stats?: HistoryReadStats;
}): Promise<SolarHistoryDay[]> {
  const { siteId, timeZone, fromDay, endDay } = params;
  if (fromDay >= endDay) return [];
  return readMonths(solarKind, {
    siteId,
    timeZone,
    rangeStart: parseSiteLocalDateToMidnight(fromDay, timeZone),
    rangeEnd: parseSiteLocalDateToMidnight(endDay, timeZone),
    changedSince: null,
    limit: Number.POSITIVE_INFINITY,
    now: params.now,
    store: params.store,
    stats: params.stats,
  });
}

/**
 * Same as `CompactHistoryStore.readEnergyDays` (oldest first, `fetchedAt > changedSince`, at most `limit`),
 * with settled past months served from the tagged cache. A `changedSince` read bypasses the cache and
 * delegates to one direct read, so the result equals the direct read.
 */
export async function readEnergyDaysWithSettledCache(params: {
  siteId: string;
  timeZone: string;
  from: Date;
  end: Date;
  changedSince: Date | null;
  limit: number;
  now?: Date;
  store?: CompactHistoryStore;
  /** Filled with where the read spent its time; for logs. */
  stats?: HistoryReadStats;
}): Promise<EnergyHistoryDay[]> {
  const { changedSince, limit } = params;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid solar history request');
  if (changedSince !== null) {
    // Incremental sync: the watermark scan touches only changed rows in SQL. An archived day that was
    // refetched has its payload inline (or its month tag invalidated), so the cached months add nothing.
    const store = params.store ?? new CompactHistoryStore(pool);
    if (params.stats) {
      params.stats.months++;
      params.stats.directReads++;
    }
    return store.readEnergyDays(params.siteId, params.from, params.end, changedSince, limit, params.stats);
  }
  const days = await readMonths(energyKind, {
    siteId: params.siteId,
    timeZone: params.timeZone,
    rangeStart: params.from,
    rangeEnd: params.end,
    changedSince: null,
    limit,
    now: params.now,
    store: params.store,
    stats: params.stats,
  });
  return days.slice(0, limit);
}
