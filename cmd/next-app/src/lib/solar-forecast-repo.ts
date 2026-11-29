import type { Pool } from 'pg';
import { addDaysInSiteTimezone, formatSiteDate, parseSiteLocalDateToMidnight } from './date-utils';
import { pool } from './db';
import type {
  SolarForecastCorrectionDTO,
  SolarForecastHourEnergy,
  SolarForecastIntervalDTO,
} from './solar-forecast-wasm';

export type SolarForecastCohort = 'same_day' | 'day_ahead';

export type CompactIntervalTuple =
  | [number, number, number]
  | [number, number, number, number];

export interface SolarForecastCorrectionSummary {
  sameDay?: SolarForecastCorrectionDTO;
  dayAhead?: SolarForecastCorrectionDTO;
}

export interface SolarForecastCacheRow {
  siteId: string;
  providerId: string;
  fingerprint: string;
  cacheRevision: string;
  fetchedAt: Date;
  coverageStart: Date;
  coverageEnd: Date;
  acClipKw: number | null;
  rawIntervals: SolarForecastIntervalDTO[];
  correctedIntervals: SolarForecastIntervalDTO[];
  correctionSummary: SolarForecastCorrectionSummary;
  correctedAt: Date;
  actualsThrough: Date | null;
  refreshInFlightUntil: Date | null;
  refreshOwner: string | null;
  updatedAt: Date;
}

export interface UpsertSolarForecastCacheInput {
  siteId: string;
  providerId?: string;
  fingerprint: string;
  cacheRevision: string;
  fetchedAt: Date;
  coverageStart: Date;
  coverageEnd: Date;
  acClipKw: number | null;
  rawIntervals: SolarForecastIntervalDTO[];
  correctedIntervals: SolarForecastIntervalDTO[];
  correctionSummary: SolarForecastCorrectionSummary;
  correctedAt: Date;
  actualsThrough: Date | null;
  /**
   * `SiteSolarLayout.updated_at` the forecast was computed from. The write is
   * skipped when the layout row has changed (or been removed) since.
   */
  layoutUpdatedAt: Date;
}

export interface SolarForecastCacheRead {
  cache: SolarForecastCacheRow;
  lastForecastRequestedAt: Date | null;
}

export type OpenMeteoSlotReservation =
  | { granted: true }
  | { granted: false; reason: 'deferred'; deferredUntil: Date }
  | { granted: false; reason: 'exhausted' };

interface RawCacheRow {
  site_id: string;
  provider_id: string;
  fingerprint: string;
  cache_revision: string;
  fetched_at: Date | string;
  coverage_start: Date | string;
  coverage_end: Date | string;
  ac_clip_kw: number | string | null;
  raw_intervals: unknown;
  corrected_intervals: unknown;
  correction_summary: SolarForecastCorrectionSummary | null;
  corrected_at: Date | string;
  actuals_through: Date | string | null;
  refresh_in_flight_until: Date | string | null;
  refresh_owner: string | null;
  updated_at: Date | string;
}

interface HistoryHourEntry {
  wh: number;
  fetchedAt: number;
}

interface RawHistoryRow {
  cohort: SolarForecastCohort;
  hours: Record<string, HistoryHourEntry> | null;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
}

export function serializeIntervals(intervals: SolarForecastIntervalDTO[]): CompactIntervalTuple[] {
  return intervals.map(interval =>
    interval.cautiousPowerKw !== undefined && interval.cautiousPowerKw !== null
      ? [interval.periodStart, interval.periodEnd, interval.powerKw, interval.cautiousPowerKw]
      : [interval.periodStart, interval.periodEnd, interval.powerKw],
  );
}

export function deserializeIntervals(raw: unknown): SolarForecastIntervalDTO[] {
  if (!Array.isArray(raw)) return [];
  const result: SolarForecastIntervalDTO[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 3) continue;
    const periodStart = Number(item[0]);
    const periodEnd = Number(item[1]);
    const powerKw = Number(item[2]);
    if (!Number.isFinite(periodStart) || !Number.isFinite(periodEnd) || !Number.isFinite(powerKw)) {
      continue;
    }
    const cautiousRaw = item.length >= 4 && item[3] !== null && item[3] !== undefined ? Number(item[3]) : null;
    result.push({
      periodStart,
      periodEnd,
      powerKw,
      ...(cautiousRaw !== null && Number.isFinite(cautiousRaw) ? { cautiousPowerKw: cautiousRaw } : {}),
    });
  }
  return result;
}

function mapCacheRow(row: RawCacheRow): SolarForecastCacheRow {
  return {
    siteId: row.site_id,
    providerId: row.provider_id,
    fingerprint: row.fingerprint,
    cacheRevision: row.cache_revision,
    fetchedAt: toDate(row.fetched_at),
    coverageStart: toDate(row.coverage_start),
    coverageEnd: toDate(row.coverage_end),
    acClipKw: row.ac_clip_kw === null || row.ac_clip_kw === undefined ? null : Number(row.ac_clip_kw),
    rawIntervals: deserializeIntervals(row.raw_intervals),
    correctedIntervals: deserializeIntervals(row.corrected_intervals),
    correctionSummary: row.correction_summary ?? {},
    correctedAt: toDate(row.corrected_at),
    actualsThrough: toNullableDate(row.actuals_through),
    refreshInFlightUntil: toNullableDate(row.refresh_in_flight_until),
    refreshOwner: row.refresh_owner ?? null,
    updatedAt: toDate(row.updated_at),
  };
}

/**
 * Integrates raw forecast intervals into the UTC hours they cover completely,
 * matching `SolarForecastHistory.utcHours` in Swift.
 */
export function integrateIntervalsToUtcHours(intervals: SolarForecastIntervalDTO[]): SolarForecastHourEnergy[] {
  if (intervals.length === 0) return [];
  const sorted = intervals
    .filter(
      item =>
        Number.isFinite(item.periodStart) &&
        Number.isFinite(item.periodEnd) &&
        item.periodStart < item.periodEnd &&
        Number.isFinite(item.powerKw) &&
        item.powerKw >= 0,
    )
    .sort((a, b) => a.periodStart - b.periodStart);

  if (sorted.length === 0) return [];

  const minStart = sorted[0].periodStart;
  const maxEnd = sorted.reduce((acc, item) => Math.max(acc, item.periodEnd), sorted[0].periodEnd);
  const firstHour = Math.floor(minStart / 3600) * 3600;
  const hours: SolarForecastHourEnergy[] = [];

  for (let hourStart = firstHour; hourStart < maxEnd; hourStart += 3600) {
    const hourEnd = hourStart + 3600;
    let cursor = hourStart;
    let energyKwh = 0;
    let complete = false;

    for (const interval of sorted) {
      if (interval.periodEnd <= cursor || interval.periodStart >= hourEnd) {
        continue;
      }
      if (interval.periodStart > cursor) {
        break;
      }
      const overlapEnd = Math.min(interval.periodEnd, hourEnd);
      if (overlapEnd > cursor) {
        energyKwh += interval.powerKw * ((overlapEnd - cursor) / 3600);
        cursor = overlapEnd;
        if (cursor === hourEnd) {
          complete = true;
          break;
        }
      }
    }

    if (complete && Number.isFinite(energyKwh)) {
      hours.push({
        hourStartSec: hourStart,
        energyWh: Math.round(energyKwh * 1000 * 10) / 10,
      });
    }
  }

  return hours;
}

export class SolarForecastRepo {
  constructor(private readonly db: Pool = pool) {}

  async getCache(siteId: string): Promise<SolarForecastCacheRow | null> {
    const res = await this.db.query<RawCacheRow>(
      'SELECT * FROM "SolarForecastCache" WHERE site_id = $1',
      [siteId],
    );
    return res.rows[0] ? mapCacheRow(res.rows[0]) : null;
  }

  /**
   * Cache row plus the layout's demand timestamp in one round trip. Returns
   * null when there is no cache row.
   */
  async getCacheWithDemand(siteId: string): Promise<SolarForecastCacheRead | null> {
    const res = await this.db.query<RawCacheRow & { last_forecast_requested_at: Date | string | null }>(
      `SELECT c.*, l.last_forecast_requested_at
       FROM "SolarForecastCache" c
       LEFT JOIN "SiteSolarLayout" l ON l.site_id = c.site_id
       WHERE c.site_id = $1`,
      [siteId],
    );
    const row = res.rows[0];
    return row
      ? { cache: mapCacheRow(row), lastForecastRequestedAt: toNullableDate(row.last_forecast_requested_at) }
      : null;
  }

  async acquireRefreshLease(
    siteId: string,
    owner: string,
    leaseSeconds = 30,
    now: Date = new Date(),
  ): Promise<boolean> {
    const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000);
    const updated = await this.db.query<{ site_id: string }>(
      `UPDATE "SolarForecastCache"
       SET refresh_in_flight_until = $3,
           refresh_owner = $2,
           updated_at = $4
       WHERE site_id = $1
         AND (refresh_in_flight_until IS NULL OR refresh_in_flight_until < $4 OR refresh_owner = $2)
       RETURNING site_id`,
      [siteId, owner, leaseUntil, now],
    );
    if (updated.rowCount && updated.rowCount > 0) {
      return true;
    }
    const existing = await this.db.query<{ site_id: string }>(
      'SELECT site_id FROM "SolarForecastCache" WHERE site_id = $1',
      [siteId],
    );
    if (existing.rowCount !== 0) {
      return false;
    }
    // No cache row yet (first forecast): lease on its own row so instances
    // racing for the first fetch get exactly one winner.
    const firstFetch = await this.db.query<{ site_id: string }>(
      `INSERT INTO "SolarForecastRefreshLease" AS lease (site_id, owner, lease_until)
       VALUES ($1, $2, $3)
       ON CONFLICT (site_id) DO UPDATE SET owner = EXCLUDED.owner, lease_until = EXCLUDED.lease_until
       WHERE lease.lease_until < $4 OR lease.owner = EXCLUDED.owner
       RETURNING site_id`,
      [siteId, owner, leaseUntil, now],
    );
    return (firstFetch.rowCount ?? 0) > 0;
  }

  async releaseRefreshLease(siteId: string, owner: string): Promise<void> {
    await this.db.query(
      `UPDATE "SolarForecastCache"
       SET refresh_in_flight_until = NULL,
           refresh_owner = NULL,
           updated_at = now()
       WHERE site_id = $1 AND refresh_owner = $2`,
      [siteId, owner],
    );
    await this.db.query(
      'DELETE FROM "SolarForecastRefreshLease" WHERE site_id = $1 AND owner = $2',
      [siteId, owner],
    );
  }

  /**
   * Writes the cache only while the layout row still has the `updated_at` the
   * forecast was computed from. Layout writes delete the cache row and bump
   * `updated_at`, so a refresh that started before the change is a no-op
   * (returns null) instead of resurrecting a stale forecast. `FOR SHARE` holds the
   * layout row until commit so a concurrent layout write waits for this insert
   * and then deletes it. Compared at
   * millisecond precision because JS dates drop Postgres microseconds.
   */
  async upsertCache(input: UpsertSolarForecastCacheInput): Promise<SolarForecastCacheRow | null> {
    const res = await this.db.query<RawCacheRow>(
      `INSERT INTO "SolarForecastCache" (
         site_id, provider_id, fingerprint, cache_revision,
         fetched_at, coverage_start, coverage_end, ac_clip_kw,
         raw_intervals, corrected_intervals, correction_summary,
         corrected_at, actuals_through, refresh_in_flight_until, refresh_owner, updated_at
       )
       SELECT
         $1, $2, $3, $4,
         $5, $6, $7, $8,
         $9::jsonb, $10::jsonb, $11::jsonb,
         $12, $13, NULL, NULL, now()
       FROM "SiteSolarLayout" l
       WHERE l.site_id = $1
         AND date_trunc('milliseconds', l.updated_at) = date_trunc('milliseconds', $14::timestamptz)
       FOR SHARE OF l
       ON CONFLICT (site_id) DO UPDATE SET
         provider_id = EXCLUDED.provider_id,
         fingerprint = EXCLUDED.fingerprint,
         cache_revision = EXCLUDED.cache_revision,
         fetched_at = EXCLUDED.fetched_at,
         coverage_start = EXCLUDED.coverage_start,
         coverage_end = EXCLUDED.coverage_end,
         ac_clip_kw = EXCLUDED.ac_clip_kw,
         raw_intervals = EXCLUDED.raw_intervals,
         corrected_intervals = EXCLUDED.corrected_intervals,
         correction_summary = EXCLUDED.correction_summary,
         corrected_at = EXCLUDED.corrected_at,
         actuals_through = EXCLUDED.actuals_through,
         refresh_in_flight_until = NULL,
         refresh_owner = NULL,
         updated_at = now()
       RETURNING *`,
      [
        input.siteId,
        input.providerId ?? 'open-meteo',
        input.fingerprint,
        input.cacheRevision,
        input.fetchedAt,
        input.coverageStart,
        input.coverageEnd,
        input.acClipKw,
        JSON.stringify(serializeIntervals(input.rawIntervals)),
        JSON.stringify(serializeIntervals(input.correctedIntervals)),
        JSON.stringify(input.correctionSummary),
        input.correctedAt,
        input.actualsThrough,
        input.layoutUpdatedAt,
      ],
    );
    return res.rows[0] ? mapCacheRow(res.rows[0]) : null;
  }

  /**
   * Merges raw UTC forecast hours into 1-row-per-local-day cohort rows, enforcing
   * `SolarForecastHistory.pastForecast` rules:
   * - `same_day`: `hourLocalDay === fetchLocalDay && fetchedAtSec <= hourStartSec`
   * - `day_ahead`: `hourLocalDay === addDays(fetchLocalDay, 1)`
   * - Existing hours are only overwritten when `fetchedAtSec > existing.fetchedAt`.
   */
  async upsertHistoryCohorts(
    siteId: string,
    fingerprint: string,
    fetchedAtSec: number,
    timeZone: string,
    rawHours: SolarForecastHourEnergy[],
  ): Promise<void> {
    if (rawHours.length === 0) return;

    const fetchLocalDay = formatSiteDate(new Date(fetchedAtSec * 1000), timeZone);
    const nextLocalDay = formatSiteDate(
      addDaysInSiteTimezone(parseSiteLocalDateToMidnight(fetchLocalDay, timeZone), 1, timeZone),
      timeZone,
    );

    const buckets = new Map<string, { cohort: SolarForecastCohort; localDay: string; hours: Record<string, HistoryHourEntry> }>();

    for (const item of rawHours) {
      if (!Number.isFinite(item.hourStartSec) || !Number.isFinite(item.energyWh) || item.energyWh < 0) {
        continue;
      }
      const hourLocalDay = formatSiteDate(new Date(item.hourStartSec * 1000), timeZone);
      const entry: HistoryHourEntry = { wh: item.energyWh, fetchedAt: fetchedAtSec };
      const hourKey = String(item.hourStartSec);

      if (hourLocalDay === fetchLocalDay && fetchedAtSec <= item.hourStartSec) {
        const key = `same_day:${hourLocalDay}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { cohort: 'same_day', localDay: hourLocalDay, hours: {} };
          buckets.set(key, bucket);
        }
        bucket.hours[hourKey] = entry;
      }

      if (hourLocalDay === nextLocalDay) {
        const key = `day_ahead:${hourLocalDay}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { cohort: 'day_ahead', localDay: hourLocalDay, hours: {} };
          buckets.set(key, bucket);
        }
        bucket.hours[hourKey] = entry;
      }
    }

    for (const bucket of buckets.values()) {
      await this.db.query(
        `INSERT INTO "SolarForecastHistory" (site_id, fingerprint, cohort, local_day, hours, updated_at)
         VALUES ($1, $2, $3, $4::date, $5::jsonb, now())
         ON CONFLICT (site_id, fingerprint, cohort, local_day) DO UPDATE SET
           hours = COALESCE(
             (
               SELECT jsonb_object_agg(
                 k,
                 CASE
                   WHEN cur.v IS NULL THEN inc.v
                   WHEN inc.v IS NULL THEN cur.v
                   WHEN (inc.v->>'fetchedAt')::double precision > (cur.v->>'fetchedAt')::double precision THEN inc.v
                   ELSE cur.v
                 END
               )
               FROM jsonb_each("SolarForecastHistory".hours) AS cur(k, v)
               FULL OUTER JOIN jsonb_each(EXCLUDED.hours) AS inc(k, v) USING (k)
             ),
             '{}'::jsonb
           ),
           updated_at = now()`,
        [siteId, fingerprint, bucket.cohort, bucket.localDay, JSON.stringify(bucket.hours)],
      );
    }
  }

  async readHistoryCohorts(
    siteId: string,
    fingerprint: string,
    fromLocalDay: string,
    nowSec: number,
  ): Promise<{
    sameDayPastForecast: SolarForecastHourEnergy[];
    dayAheadPastForecast: SolarForecastHourEnergy[];
  }> {
    const res = await this.db.query<RawHistoryRow>(
      `SELECT cohort, hours
       FROM "SolarForecastHistory"
       WHERE site_id = $1
         AND fingerprint = $2
         AND local_day >= $3::date`,
      [siteId, fingerprint, fromLocalDay],
    );

    const sameDayMap = new Map<number, number>();
    const dayAheadMap = new Map<number, number>();

    for (const row of res.rows) {
      const target = row.cohort === 'same_day' ? sameDayMap : dayAheadMap;
      const hours = row.hours ?? {};
      for (const [hourKey, entry] of Object.entries(hours)) {
        const hourStartSec = Number(hourKey);
        if (
          !Number.isFinite(hourStartSec) ||
          hourStartSec >= nowSec ||
          !entry ||
          !Number.isFinite(entry.wh)
        ) {
          continue;
        }
        target.set(hourStartSec, entry.wh);
      }
    }

    const toSortedList = (map: Map<number, number>): SolarForecastHourEnergy[] =>
      Array.from(map.entries())
        .sort(([a], [b]) => a - b)
        .map(([hourStartSec, energyWh]) => ({ hourStartSec, energyWh }));

    return {
      sameDayPastForecast: toSortedList(sameDayMap),
      dayAheadPastForecast: toSortedList(dayAheadMap),
    };
  }

  async reserveOpenMeteoSlot(
    now: Date = new Date(),
    maxPerHour = 60,
  ): Promise<OpenMeteoSlotReservation> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO "OpenMeteoRequestLedger" (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
      const res = await client.query<{
        deferred_until: Date | string | null;
        request_timestamps: Array<Date | string> | null;
      }>(
        'SELECT deferred_until, request_timestamps FROM "OpenMeteoRequestLedger" WHERE id = 1 FOR UPDATE',
      );
      const row = res.rows[0];
      const deferredUntil = toNullableDate(row?.deferred_until);
      if (deferredUntil && deferredUntil.getTime() > now.getTime()) {
        await client.query('ROLLBACK');
        return { granted: false, reason: 'deferred', deferredUntil };
      }

      // Prune only expired entries. A reservation newer than this caller's `now`
      // was made by a caller that reached the lock first; dropping it would let
      // out-of-order callers exceed the shared hourly budget.
      const windowStartMs = now.getTime() - 3_600_000;
      const pruned = (row?.request_timestamps ?? [])
        .map(toDate)
        .filter(ts => Number.isFinite(ts.getTime()) && ts.getTime() > windowStartMs);

      if (pruned.length >= maxPerHour) {
        await client.query(
          `UPDATE "OpenMeteoRequestLedger"
           SET request_timestamps = $1::timestamptz[],
               updated_at = $2
           WHERE id = 1`,
          [pruned, now],
        );
        await client.query('COMMIT');
        return { granted: false, reason: 'exhausted' };
      }

      const nextTimestamps = [...pruned, now];
      await client.query(
        `UPDATE "OpenMeteoRequestLedger"
         SET request_timestamps = $1::timestamptz[],
             updated_at = $2
         WHERE id = 1`,
        [nextTimestamps, now],
      );
      await client.query('COMMIT');
      return { granted: true };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async recordOpenMeteoDeferral(deferredUntil: Date): Promise<void> {
    await this.db.query(
      `INSERT INTO "OpenMeteoRequestLedger" (id, deferred_until, updated_at)
       VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET
         deferred_until = GREATEST(COALESCE("OpenMeteoRequestLedger".deferred_until, EXCLUDED.deferred_until), EXCLUDED.deferred_until),
         updated_at = now()`,
      [deferredUntil],
    );
  }

  async isOpenMeteoDeferred(now: Date = new Date()): Promise<boolean> {
    const res = await this.db.query<{ deferred: boolean }>(
      `SELECT (deferred_until IS NOT NULL AND deferred_until > $1) AS deferred
       FROM "OpenMeteoRequestLedger"
       WHERE id = 1`,
      [now],
    );
    return Boolean(res.rows[0]?.deferred);
  }

  async touchForecastDemand(siteId: string, now: Date = new Date()): Promise<void> {
    const minBefore = new Date(now.getTime() - 3_600_000);
    await this.db.query(
      `UPDATE "SiteSolarLayout"
       SET last_forecast_requested_at = $2
       WHERE site_id = $1
         AND (last_forecast_requested_at IS NULL OR last_forecast_requested_at < $3)`,
      [siteId, now, minBefore],
    );
  }

  async listDueSiteIds(now: Date = new Date(), limit = 10): Promise<string[]> {
    const staleBefore = new Date(now.getTime() - 6 * 3_600_000);
    const coverageMinEnd = new Date(now.getTime() + 24 * 3_600_000);
    const demandSince = new Date(now.getTime() - 7 * 86_400_000);
    const res = await this.db.query<{ site_id: string }>(
      `SELECT l.site_id
       FROM "SiteSolarLayout" l
       JOIN "Site" s ON s.id = l.site_id
       JOIN "User" u ON u.id = COALESCE(s.tesla_connection_user_id, s.user_id)
       LEFT JOIN "SolarForecastCache" c ON c.site_id = l.site_id
       WHERE u.is_active = true
         AND l.last_forecast_requested_at >= $4
         AND l.latitude IS NOT NULL
         AND l.longitude IS NOT NULL
         AND (
           (
             l.manual_layout IS NOT NULL
             AND jsonb_typeof(l.manual_layout->'systems') = 'array'
             AND jsonb_array_length(l.manual_layout->'systems') > 0
           )
           OR (
             l.status = 'detected'
             AND l.result IS NOT NULL
             AND l.result->>'status' = 'detected'
             AND l.result->>'confidence' IN ('high', 'medium')
             AND jsonb_typeof(l.result->'planes') = 'array'
             AND jsonb_array_length(l.result->'planes') > 0
           )
         )
         AND (
           c.site_id IS NULL
           OR c.fetched_at < $1
           OR c.coverage_end < $2
         )
         AND (c.refresh_in_flight_until IS NULL OR c.refresh_in_flight_until < $3)
       ORDER BY c.fetched_at ASC NULLS FIRST, l.site_id ASC
       LIMIT $5`,
      [staleBefore, coverageMinEnd, now, demandSince, limit],
    );
    return res.rows.map(r => r.site_id);
  }
}
