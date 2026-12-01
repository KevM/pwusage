import { revalidateTag } from 'next/cache';
import { parseSiteLocalDateToMidnight } from './date-utils';
import { pool } from './db';
import { clearHouseholdPatternCacheForSite } from './household-pattern-cache';
import { CompactHistoryStore, type EnergyHistoryDay, type SolarHistoryDay } from './prototypes/compact-history-store';
import type { HistoryReadStats } from './history-read-stats';

/*
 * Multi-month day-record reads. The file name is historical: settled months used to be cached per
 * site-month in the Next data cache (decoded JSON, ~10x the compressed bytes) to save Supabase egress.
 * Settled payloads now live in R2, so a read is one Postgres query for rows and pointers plus one ranged
 * GET per archive object (a year roll-up serves a whole year), which costs about what ~37 cache lookups
 * did and can never serve a stale month. See history-archive/README.md.
 */

/** A site-local day is at least 23 hours, so this many slots cover every day starting in `[from, end)`. */
const MIN_DAY_MS = 23 * 3_600_000;

export function solarActualsClosedTag(siteId: string): string {
  return `solar-actuals-closed:${siteId}`;
}

export function householdPatternTag(siteId: string): string {
  return `household-pattern:${siteId}`;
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

export function isNextCacheUnavailableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /incrementalCache|staticGenerationAsyncStorage|headers|workUnitAsyncStorage/i.test(error.message);
}

/**
 * Reads every solar day in `[fromDay, endDay)` (site-local `YYYY-MM-DD` strings), oldest first, in one
 * store read. An archived day that cannot be read (R2 error, checksum mismatch) fails the whole read.
 */
export async function readSolarDaysWithSettledCache(params: {
  siteId: string;
  timeZone: string;
  fromDay: string;
  endDay: string;
  store?: CompactHistoryStore;
  stats?: HistoryReadStats;
}): Promise<SolarHistoryDay[]> {
  const { siteId, timeZone, fromDay, endDay } = params;
  if (fromDay >= endDay) return [];
  const from = parseSiteLocalDateToMidnight(fromDay, timeZone);
  const end = parseSiteLocalDateToMidnight(endDay, timeZone);
  const everyDay = Math.ceil((+end - +from) / MIN_DAY_MS) + 1;
  const store = params.store ?? new CompactHistoryStore(pool);
  return store.readSolarDays(siteId, from, end, null, everyDay, params.stats);
}

/**
 * Same as `CompactHistoryStore.readEnergyDays` (oldest first, `fetchedAt > changedSince`, at most `limit`):
 * one Postgres query, then each archive object's days in coalesced ranged GETs. An archived day that cannot
 * be read fails the whole read; it never comes back as an empty or missing day.
 */
export async function readEnergyDaysWithSettledCache(params: {
  siteId: string;
  timeZone: string;
  from: Date;
  end: Date;
  changedSince: Date | null;
  limit: number;
  store?: CompactHistoryStore;
  /** Filled with where the read spent its time; for logs. */
  stats?: HistoryReadStats;
}): Promise<EnergyHistoryDay[]> {
  const { limit } = params;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid solar history request');
  const store = params.store ?? new CompactHistoryStore(pool);
  return store.readEnergyDays(params.siteId, params.from, params.end, params.changedSince, limit, params.stats);
}
