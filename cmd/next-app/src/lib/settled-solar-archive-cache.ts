import { revalidateTag, unstable_cache } from 'next/cache';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight, parseSiteLocalDateToMidnight } from './date-utils';
import { pool } from './db';
import { clearHouseholdPatternCacheForSite } from './household-pattern-cache';
import { CompactHistoryStore, type SolarHistoryDay } from './prototypes/compact-history-store';
import { DAY_GAP_HEAL_DAYS, type DayRecordStatus } from './prototypes/day-attribution';

interface CachedSolarDay {
  dayStartMs: number;
  status: DayRecordStatus;
  fetchedAtMs: number | null;
  expectedSlots: number;
  samples: Array<{ t: number; s: number }>;
}

const DAY_MS = 86_400_000;
const MONTH_READ_LIMIT = 40;

export function solarArchiveSiteTag(siteId: string): string {
  return `solar-archive:${siteId}`;
}

export function solarArchiveMonthTag(siteId: string, yyyyMm: string): string {
  return `solar-archive:${siteId}:${yyyyMm}`;
}

export function solarActualsClosedTag(siteId: string): string {
  return `solar-actuals-closed:${siteId}`;
}

export function householdPatternTag(siteId: string): string {
  return `household-pattern:${siteId}`;
}

export function invalidateSettledSolarArchiveCache(siteId: string, yyyyMm?: string): void {
  try {
    revalidateTag(yyyyMm ? solarArchiveMonthTag(siteId, yyyyMm) : solarArchiveSiteTag(siteId), { expire: 0 });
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

function deserializeDays(rows: CachedSolarDay[]): SolarHistoryDay[] {
  return rows.map(row => ({
    dayStart: new Date(row.dayStartMs),
    status: row.status,
    fetchedAt: row.fetchedAtMs === null ? null : new Date(row.fetchedAtMs),
    expectedSlots: row.expectedSlots,
    samples: row.samples.map(sample => ({
      timestamp: new Date(sample.t),
      solarWh: sample.s,
    })),
  }));
}

function serializeDays(rows: SolarHistoryDay[]): CachedSolarDay[] {
  return rows.map(row => ({
    dayStartMs: row.dayStart.getTime(),
    status: row.status,
    fetchedAtMs: row.fetchedAt ? row.fetchedAt.getTime() : null,
    expectedSlots: row.expectedSlots,
    samples: row.samples.map(sample => ({
      t: sample.timestamp.getTime(),
      s: sample.solarWh,
    })),
  }));
}

function nextMonthYyyyMm(yyyyMm: string): string {
  const [yearStr, monthStr] = yyyyMm.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (month === 12) {
    return `${year + 1}-01`;
  }
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

async function readSolarMonthDirect(
  siteId: string,
  from: Date,
  end: Date,
  store: CompactHistoryStore,
): Promise<SolarHistoryDay[]> {
  return store.readSolarDays(siteId, from, end, null, MONTH_READ_LIMIT);
}

async function readSettledSolarMonthCached(
  siteId: string,
  yyyyMm: string,
  fromIso: string,
  endIso: string,
): Promise<CachedSolarDay[]> {
  const loader = unstable_cache(
    async () => {
      const store = new CompactHistoryStore(pool);
      const rows = await store.readSolarDays(siteId, new Date(fromIso), new Date(endIso), null, MONTH_READ_LIMIT);
      return serializeDays(rows);
    },
    ['settled-solar-archive-month', siteId, yyyyMm, fromIso, endIso],
    {
      tags: [solarArchiveSiteTag(siteId), solarArchiveMonthTag(siteId, yyyyMm)],
      revalidate: 60 * 60 * 24 * 30,
    },
  );
  return loader();
}

export function isNextCacheUnavailableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /incrementalCache|staticGenerationAsyncStorage|headers|workUnitAsyncStorage/i.test(error.message);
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
}): Promise<SolarHistoryDay[]> {
  const { siteId, timeZone, fromDay, endDay } = params;
  if (fromDay >= endDay) return [];

  const now = params.now ?? new Date();
  const store = params.store ?? new CompactHistoryStore(pool);
  const settledCutoff = getSiteMidnight(new Date(now.getTime() - DAY_GAP_HEAL_DAYS * DAY_MS), timeZone);

  const rangeStart = parseSiteLocalDateToMidnight(fromDay, timeZone);
  const rangeEnd = parseSiteLocalDateToMidnight(endDay, timeZone);

  const results: SolarHistoryDay[] = [];
  let cursorMonth = fromDay.slice(0, 7);
  const lastIncludedDay = formatSiteDate(addDaysInSiteTimezone(rangeEnd, -1, timeZone), timeZone);
  const lastMonth = lastIncludedDay.slice(0, 7);

  while (cursorMonth <= lastMonth) {
    const monthStart = parseSiteLocalDateToMidnight(`${cursorMonth}-01`, timeZone);
    const nextMonth = nextMonthYyyyMm(cursorMonth);
    const monthEnd = parseSiteLocalDateToMidnight(`${nextMonth}-01`, timeZone);
    const sliceStart = monthStart > rangeStart ? monthStart : rangeStart;
    const sliceEnd = monthEnd < rangeEnd ? monthEnd : rangeEnd;

    if (sliceStart < sliceEnd) {
      const isWholeSettledMonth =
        sliceStart.getTime() === monthStart.getTime() &&
        sliceEnd.getTime() === monthEnd.getTime() &&
        monthEnd.getTime() <= settledCutoff.getTime();

      if (isWholeSettledMonth && !params.store) {
        try {
          const cached = await readSettledSolarMonthCached(
            siteId,
            cursorMonth,
            sliceStart.toISOString(),
            sliceEnd.toISOString(),
          );
          results.push(...deserializeDays(cached));
        } catch (error) {
          if (!isNextCacheUnavailableError(error)) throw error;
          results.push(...(await readSolarMonthDirect(siteId, sliceStart, sliceEnd, store)));
        }
      } else {
        results.push(...(await readSolarMonthDirect(siteId, sliceStart, sliceEnd, store)));
      }
    }

    cursorMonth = nextMonth;
  }

  return results;
}
