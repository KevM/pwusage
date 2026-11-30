/**
 * Where a multi-month day-record read spent its time, for logs. Counts are exact; the `*Ms` fields are
 * summed across concurrent reads, so they can add up to more than the read's wall time. Holds no user data.
 */
export interface HistoryReadStats {
  /** Month slices the read walked. */
  months: number;
  /** Whole settled months answered by the tagged cache without touching Postgres or R2. */
  cacheHits: number;
  /** Whole settled months the tagged cache had to load (counted as Postgres + R2 reads below as well). */
  cacheMisses: number;
  /** Slices read straight from Postgres (unsettled months, partial months, or no cache available). */
  directReads: number;
  /** Postgres query time of the store reads (hits do no store read). */
  dbMs: number;
  /** Object-store (R2) resolve time of the store reads. */
  r2Ms: number;
  /** Days whose payload came from the object store. */
  r2Days: number;
  /** Payload decode time of the store reads. */
  decodeMs: number;
}

export function newHistoryReadStats(): HistoryReadStats {
  return { months: 0, cacheHits: 0, cacheMisses: 0, directReads: 0, dbMs: 0, r2Ms: 0, r2Days: 0, decodeMs: 0 };
}

/** The stats as log fields, with times rounded to whole milliseconds. */
export function historyReadStatsFields(stats: HistoryReadStats): Record<string, number> {
  return {
    readMonths: stats.months,
    readCacheHits: stats.cacheHits,
    readCacheMisses: stats.cacheMisses,
    readDirect: stats.directReads,
    readDbMs: Math.round(stats.dbMs),
    readR2Ms: Math.round(stats.r2Ms),
    readR2Days: stats.r2Days,
    readDecodeMs: Math.round(stats.decodeMs),
  };
}
