import type { Pool } from 'pg';
import { TeslaRateLimitError, type TeslaClient } from '../tesla-client';
import type { EnsureDataResult } from '../importer';
import type { DateWindow } from '../importer/import-planner';
import { siteAuthRestoredSql, siteConnectionUserSql } from '../site-outage-sql';
import { isTeslaConnectionRequired } from '../tesla-refresh-outcome';
import type { ArchiveCandidate } from './archive-month';

/** Connection-required or rejected-credential failures: Tesla cannot be asked until re-auth. */
function isTerminalTeslaConnectionError(error: unknown): boolean {
  return isTeslaConnectionRequired(error) || (error instanceof Error && error.name === 'TeslaAuthError');
}

export interface HealDeps {
  pool: Pool;
  createClient(siteId: string): Promise<TeslaClient | null>;
  refetch(client: TeslaClient, siteId: string, days: DateWindow[], maxTimeMs: number): Promise<EnsureDataResult>;
}

/** Production wiring; the Tesla and importer modules load lazily so unit tests stay light. */
export function defaultHealDeps(pool: Pool): HealDeps {
  return {
    pool,
    // Surface 429s: an in-process Retry-After sleep (often 20 s+) outlives the cron's I/O deadline.
    createClient: async siteId => (await import('../tesla-client-factory')).createTeslaClientForSite(siteId, { rateLimit: 'surface' }),
    refetch: async (client, siteId, days, maxTimeMs) => {
      const { Importer } = await import('../importer');
      return new Importer(client).refetchDays(siteId, days, { maxTimeMs });
    },
  };
}

interface DayRow { day_start: Date; day_end: Date }
const toWindows = (rows: DayRow[]): DateWindow[] =>
  rows.map(r => ({ start: new Date(r.day_start), end: new Date(r.day_end) }));

/**
 * Site-local days of the month that are missing, open or gapped, from the later of the month start,
 * the site's first stored day and its history backfill start (nothing exists before real data begins).
 * A day already attempted is skipped, except a `no_token` one whose site re-authorized since.
 */
async function selectHealTargets(pool: Pool, c: ArchiveCandidate): Promise<DateWindow[]> {
  const { rows } = await pool.query<DayRow>(
    `WITH first AS (
       SELECT min(day_start) AS first_day FROM "EnergyDayArchive" WHERE site_id = $1
     ), days AS (
       SELECT (d AT TIME ZONE $2) AS day_start, ((d + interval '1 day') AT TIME ZONE $2) AS day_end
       FROM generate_series(($3::timestamptz AT TIME ZONE $2), ($4::timestamptz AT TIME ZONE $2) - interval '1 day', interval '1 day') d
     )
     SELECT days.day_start, days.day_end
     FROM days
     CROSS JOIN first
     JOIN "Site" s ON s.id = $1
     LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()}
     LEFT JOIN "EnergyDayArchive" a ON a.site_id = $1 AND a.day_start = days.day_start
     LEFT JOIN "ArchiveHealAttempt" h ON h.site_id = $1 AND h.day_start = days.day_start
     WHERE first.first_day IS NOT NULL AND days.day_start >= first.first_day
       AND (s.history_backfill_from IS NULL
            OR days.day_start >= date_trunc('day', s.history_backfill_from AT TIME ZONE $2) AT TIME ZONE $2)
       AND (a.day_start IS NULL OR a.status IN ('open', 'gapped'))
       AND (h.day_start IS NULL
            OR (h.reason = 'no_token' AND ${siteAuthRestoredSql()} > h.attempted_at))
     ORDER BY days.day_start`,
    [c.siteId, c.timezone, c.monthStart, c.monthEnd],
  );
  return toWindows(rows);
}

async function recordAttempts(pool: Pool, siteId: string, days: DateWindow[], reason: 'no_token' | 'tesla_missing', now: Date): Promise<void> {
  if (!days.length) return;
  await pool.query(
    `INSERT INTO "ArchiveHealAttempt" (site_id, day_start, reason, attempted_at)
     SELECT $1, d, $3, $4 FROM unnest($2::timestamptz[]) AS d
     ON CONFLICT (site_id, day_start) DO UPDATE SET reason = EXCLUDED.reason, attempted_at = EXCLUDED.attempted_at`,
    [siteId, days.map(d => d.start), reason, now],
  );
}

/** Record `tesla_missing` for the given days that are still missing, open or gapped. */
async function recordStillMissing(pool: Pool, siteId: string, days: DateWindow[], now: Date): Promise<void> {
  if (!days.length) return;
  const { rows } = await pool.query<{ day_start: Date }>(
    `SELECT d AS day_start FROM unnest($2::timestamptz[]) AS d
     LEFT JOIN "EnergyDayArchive" a ON a.site_id = $1 AND a.day_start = d
     WHERE a.day_start IS NULL OR a.status IN ('open', 'gapped')`,
    [siteId, days.map(d => d.start)],
  );
  const missing = new Set(rows.map(r => +new Date(r.day_start)));
  await recordAttempts(pool, siteId, days.filter(d => missing.has(+d.start)), 'tesla_missing', now);
}

/**
 * `ready`: every gap was refetched or recorded. `budget`: the time ran out, so the pass should stop.
 * `retry`: the import lock was busy or some requests failed; skip this candidate, its unanswered
 * days stay eligible, and the pass carries on. `rate-limited`: Tesla answered 429, so the pass
 * should stop asking; days already written stay written and the rest stay eligible.
 */
export type HealOutcome = 'ready' | 'budget' | 'retry' | 'rate-limited';

async function healDays(
  deps: HealDeps, siteId: string, days: DateWindow[], opts: { now: Date; maxTimeMs: number },
): Promise<HealOutcome> {
  if (!days.length) return 'ready';
  const client = await deps.createClient(siteId);
  if (!client) {
    await recordAttempts(deps.pool, siteId, days, 'no_token', opts.now);
    return 'ready';
  }
  let res: EnsureDataResult;
  try {
    res = await deps.refetch(client, siteId, days, opts.maxTimeMs);
  } catch (error) {
    if (error instanceof TeslaRateLimitError) return 'rate-limited';
    // A stored token whose connection is revoked or needs reconnecting still yields a client;
    // treat it like no token so the month archives and the days retry after re-auth.
    if (!isTerminalTeslaConnectionError(error)) throw error;
    await recordAttempts(deps.pool, siteId, days, 'no_token', opts.now);
    return 'ready';
  }
  if (!res.complete) {
    // Only days Tesla actually answered can be recorded as missing; a failed request or a day
    // the budget never reached stays eligible for the next run.
    await recordStillMissing(deps.pool, siteId, res.answeredWindows ?? [], opts.now);
    return res.timeBudgetExceeded ? 'budget' : 'retry';
  }
  await recordStillMissing(deps.pool, siteId, days, opts.now);
  return 'ready';
}

/**
 * Fills what Tesla can still supply before a month is packed. Only `ready` lets the month archive:
 * every remaining gap was either refetched or recorded in ArchiveHealAttempt so it is not retried.
 * See `HealOutcome` for `budget` and `retry`.
 */
export async function healMonthBeforeArchive(
  deps: HealDeps, c: ArchiveCandidate, opts: { now: Date; maxTimeMs: number },
): Promise<HealOutcome> {
  return healDays(deps, c.siteId, await selectHealTargets(deps.pool, c), opts);
}

/**
 * Days of already-archived months that were given up on for lack of a token and whose site has
 * re-authorized since. Refetching them lands bytes in Postgres; the next archive run repacks.
 * Ordered by site and day; `limit` caps the total days returned.
 */
export async function findReauthRefetchDays(
  pool: Pool, opts: { limit: number; siteIds: string[] | null },
): Promise<Array<{ siteId: string; days: DateWindow[] }>> {
  const { rows } = await pool.query<DayRow & { site_id: string }>(
    `SELECT h.site_id, h.day_start, ((h.day_start AT TIME ZONE s.timezone) + interval '1 day') AT TIME ZONE s.timezone AS day_end
     FROM "ArchiveHealAttempt" h
     JOIN "Site" s ON s.id = h.site_id
     LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()}
     LEFT JOIN "EnergyDayArchive" a ON a.site_id = h.site_id AND a.day_start = h.day_start
     WHERE h.reason = 'no_token' AND ${siteAuthRestoredSql()} > h.attempted_at
       AND ($2::text[] IS NULL OR h.site_id = ANY($2::text[]))
       AND (a.day_start IS NULL OR a.status IN ('open', 'gapped'))
       AND EXISTS (
         SELECT 1 FROM "EnergyDayArchive" m
         WHERE m.site_id = h.site_id AND m.archive_object IS NOT NULL
           AND date_trunc('month', m.day_start AT TIME ZONE s.timezone) = date_trunc('month', h.day_start AT TIME ZONE s.timezone))
     ORDER BY h.site_id, h.day_start
     LIMIT $1`,
    [opts.limit, opts.siteIds],
  );
  const bySite = new Map<string, DateWindow[]>();
  for (const r of rows) {
    const list = bySite.get(r.site_id) ?? [];
    list.push({ start: new Date(r.day_start), end: new Date(r.day_end) });
    bySite.set(r.site_id, list);
  }
  return [...bySite].map(([siteId, days]) => ({ siteId, days }));
}

/** Refetches days from `findReauthRefetchDays`; whatever Tesla still lacks is recorded `tesla_missing`. */
export async function refetchReauthDays(
  deps: HealDeps, siteId: string, days: DateWindow[], opts: { now: Date; maxTimeMs: number },
): Promise<HealOutcome> {
  return healDays(deps, siteId, days, opts);
}
