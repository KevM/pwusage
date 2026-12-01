/**
 * Where a day-record history read spent its time, for logs. Counts are exact; the `*Ms` fields are
 * summed across the store reads, so they can add up to more than the read's wall time. Holds no user data.
 */
export interface HistoryReadStats {
  /** Postgres query time of the store reads (row metadata, archive pointers and any inline payloads). */
  dbMs: number;
  /** Object-store (R2) resolve time of the store reads. */
  r2Ms: number;
  /** Days whose payload came from the object store. */
  r2Days: number;
  /** Ranged GETs sent to the object store (days in one object within 4 KiB coalesce into one GET). */
  r2Requests: number;
  /** Bytes those GETs asked for. */
  r2Bytes: number;
  /** Payload decode time of the store reads. */
  decodeMs: number;
}

export function newHistoryReadStats(): HistoryReadStats {
  return { dbMs: 0, r2Ms: 0, r2Days: 0, r2Requests: 0, r2Bytes: 0, decodeMs: 0 };
}

/** The stats as log fields, with times rounded to whole milliseconds. */
export function historyReadStatsFields(stats: HistoryReadStats): Record<string, number> {
  return {
    readDbMs: Math.round(stats.dbMs),
    readR2Ms: Math.round(stats.r2Ms),
    readR2Days: stats.r2Days,
    readR2Requests: stats.r2Requests,
    readR2Bytes: stats.r2Bytes,
    readDecodeMs: Math.round(stats.decodeMs),
  };
}
