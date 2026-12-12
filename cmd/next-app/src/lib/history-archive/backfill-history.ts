import type { Pool } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '../date-utils';
import type { EnsureDataResult } from '../importer';
import type { DateWindow } from '../importer/import-planner';
import { siteConnectionUserSql } from '../site-outage-sql';
import { siteHistoryStart } from '../site-history-start';
import { isTeslaAuthError, TeslaRateLimitError, type TeslaClient } from '../tesla-client';
import { isTeslaConnectionRequired, usableTeslaConnectionSql } from '../tesla-refresh-outcome';
import { IoDeadlineError, ioSignal } from '../io-deadline';
import { logEvent } from '../observability';
import { isDevDatabase } from './bucket-guard';

/**
 * Server-side walk of each site's history back to its first real data, in budgeted, resumable runs
 * (`/api/cron/backfill-history`). Design: docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md.
 * Filled months reach R2 and the year files through the ordinary archive pass.
 */

/** The walk starts below the trailing window heal-gaps owns. */
export const START_OFFSET_DAYS = 14;
export const SLICE_DAYS = 31;
/** Tesla days one site may fetch per run (two Tesla calls each). */
export const SITE_MAX_TESLA_DAYS = 15;
export const SITE_MAX_MS = 20_000;
/** Covered slices a site may skip through per run without Tesla calls. */
export const SITE_MAX_SLICES = 24;
export const SITE_LIMIT = 6;
/** A site only starts with this much of the run budget left. */
export const SITE_MIN_REMAINING_MS = 5_000;
/**
 * Days directly below the oldest day with samples, every one answered empty by Tesla (an `empty` record,
 * not a skipped failure), that end the walk: a pre-provisioning gap or a wrong install date.
 */
export const EMPTY_RUN_STOP_DAYS = 60;
/** Settled days still inline (payload not in R2) above which the run waits for the archive pass. */
export const BACKLOG_MAX_DAYS = 1_500;
/** Consecutive runs a slice may fail before the walk moves past it, leaving its days unverified. */
export const MAX_SLICE_FAILURES = 3;
/**
 * Times a walk that ends with unverified days goes back to its start to retry them (covered slices cost no
 * Tesla call). After that the site finishes as `finished-unverified` and records no boundary unless the days
 * below its oldest data were all verified.
 */
export const MAX_REVISITS = 2;
export const REVISIT_DELAY_MS = 6 * 3600_000;
export const NO_TOKEN_RETRY_MS = 24 * 3600_000;
const FAILURE_BACKOFF_MS = 30 * 60_000;

export interface BackfillSite {
  siteId: string;
  timezone: string;
  installed: Date;
  backfillFrom: Date | null;
  connectionUserId: string;
  /** Site-local date the walk has covered down to; null before the first run. */
  checkedFrom: string | null;
  /** Site-local date the walk started from (its first cursor); a revisit goes back here. */
  startedFrom: string | null;
  failures: number;
  revisits: number;
}

export type BackfillOutcome =
  | 'advanced' | 'finished' | 'finished-unverified' | 'revisit' | 'partial' | 'busy' | 'no-tokens' | 'rate-limited'
  | 'failed' | 'skipped-stuck';

export interface BackfillProgress {
  checkedFrom: string;
  startedFrom: string;
  failures: number;
  revisits: number;
  nextAttemptAt: Date | null;
  outcome: BackfillOutcome;
  finished: boolean;
  now: Date;
}

/** The SQL side, one implementation per database (`createBackfillStore`); faked in unit tests. */
export interface BackfillStore {
  isDevDatabase(): Promise<boolean>;
  databaseBytes(): Promise<number>;
  /** Days with an inline payload that ended before the archive's 14-day settled window. */
  inlineBacklogDays(now: Date): Promise<number>;
  findSites(now: Date, opts: { limit: number; siteIds: string[] | null }): Promise<BackfillSite[]>;
  /** The site's oldest day record holding samples. */
  oldestDataDay(siteId: string): Promise<Date | null>;
  /** Day records in [start, end): all of them, and those Tesla answered as empty. */
  dayCounts(siteId: string, start: Date, end: Date): Promise<{ records: number; empty: number }>;
  saveProgress(siteId: string, progress: BackfillProgress): Promise<void>;
  /** Move `Site.history_backfill_from` later (never earlier). */
  recordHistoryStart(siteId: string, from: Date): Promise<void>;
  setUserRetryAfter(userId: string, retryAt: Date): Promise<void>;
}

/** The Tesla side: planning and importing through the importer, under its site lock. */
export interface BackfillTesla {
  plan(site: { id: string; timezone: string; installed: Date }, start: Date, end: Date): Promise<DateWindow[]>;
  createClient(siteId: string): Promise<TeslaClient | null>;
  fill(client: TeslaClient, siteId: string, start: Date, end: Date, budget: { maxWindows: number; maxTimeMs: number }): Promise<EnsureDataResult>;
}

export interface BackfillSiteResult {
  siteId: string;
  outcome: BackfillOutcome;
  daysFilled: number;
  checkedFrom: string;
}

export interface BackfillPassSummary {
  sitesTouched: number;
  daysFilled: number;
  sitesFinished: number;
  sites: BackfillSiteResult[];
  stopped: 'done' | 'budget' | 'disabled' | 'dev-database' | 'db-size' | 'archive-backlog';
}

export interface BackfillPassDeps {
  store: BackfillStore;
  tesla: BackfillTesla;
  now: () => Date;
  maxDbBytes: number;
}

/** The cron's I/O deadline expired: stop the run instead of failing every remaining site. */
const isDeadline = (error: unknown) => error instanceof IoDeadlineError || ioSignal()?.aborted === true;

const plainDay = (day: string) => Temporal.PlainDate.from(day);
const addDays = (day: string, n: number) => plainDay(day).add({ days: n }).toString();
const maxDay = (a: string, b: string) => (Temporal.PlainDate.compare(plainDay(a), plainDay(b)) >= 0 ? a : b);
const daysBetween = (from: string, to: string) => plainDay(from).until(plainDay(to), { largestUnit: 'days' }).days;

/** One backfill run: gates, then a fair turn for each due site until the budget is spent. */
export async function runBackfillPass(
  deps: BackfillPassDeps,
  opts: { siteIds: string[] | null; budgetMs: number },
): Promise<BackfillPassSummary> {
  const { store, now } = deps;
  const summary: BackfillPassSummary = { sitesTouched: 0, daysFilled: 0, sitesFinished: 0, sites: [], stopped: 'done' };
  if (await store.isDevDatabase()) return { ...summary, stopped: 'dev-database' };
  if (await store.databaseBytes() > deps.maxDbBytes) return { ...summary, stopped: 'db-size' };
  const startedAt = now().getTime();
  if (await store.inlineBacklogDays(new Date(startedAt)) > BACKLOG_MAX_DAYS) return { ...summary, stopped: 'archive-backlog' };
  const remainingMs = () => opts.budgetMs - (now().getTime() - startedAt);

  const sites = await store.findSites(new Date(startedAt), { limit: SITE_LIMIT, siteIds: opts.siteIds });
  const pausedUsers = new Set<string>();
  for (const site of sites) {
    if (remainingMs() < SITE_MIN_REMAINING_MS) { summary.stopped = 'budget'; break; }
    if (pausedUsers.has(site.connectionUserId)) continue;
    let result: BackfillSiteResult;
    try {
      result = await backfillSite(deps, site, Math.min(SITE_MAX_MS, remainingMs() - SITE_MIN_REMAINING_MS / 2));
    } catch (error) {
      if (isDeadline(error)) throw error;
      // Already saved as failed and backed off (backfillSite's finally); the other sites still get their turn.
      logEvent('error', 'cron.backfill-history.site-failed', { siteId: site.siteId, error });
      result = { siteId: site.siteId, outcome: 'failed', daysFilled: 0, checkedFrom: site.checkedFrom ?? '' };
    }
    summary.sites.push(result);
    summary.sitesTouched++;
    summary.daysFilled += result.daysFilled;
    if (result.outcome === 'finished' || result.outcome === 'finished-unverified') summary.sitesFinished++;
    if (result.outcome === 'rate-limited') pausedUsers.add(site.connectionUserId);
  }
  return summary;
}

/** Walk one site back from its cursor in slices until finished, out of budget, or stopped by Tesla. */
async function backfillSite(deps: BackfillPassDeps, site: BackfillSite, maxMs: number): Promise<BackfillSiteResult> {
  const { store, tesla, now } = deps;
  const startedAt = now().getTime();
  const tz = site.timezone;
  const historyStart = siteHistoryStart(site.installed, site.backfillFrom, tz).toString();
  let checkedFrom = site.checkedFrom ?? addDays(formatSiteDate(new Date(startedAt), tz), -START_OFFSET_DAYS);
  const startedFrom = site.startedFrom ?? checkedFrom;
  let failures = site.failures;
  let revisits = site.revisits;
  let nextAttemptAt: Date | null = null;
  let daysFilled = 0;
  let outcome: BackfillOutcome = 'advanced';
  let finished = false;
  let oldestData: string | null | undefined;
  let client: TeslaClient | null | undefined;
  const oldest = async () => {
    if (oldestData === undefined) {
      const day = await store.oldestDataDay(site.siteId);
      oldestData = day ? formatSiteDate(day, tz) : null;
    }
    return oldestData;
  };

  /** Day records in [from, to) of the site's local days: whether every day has one, and whether all are empty. */
  const verified = async (from: string, to: string) => {
    const days = daysBetween(from, to);
    if (days <= 0) return { complete: true, allEmpty: true };
    const counts = await store.dayCounts(site.siteId, parseSiteLocalDateToMidnight(from, tz), parseSiteLocalDateToMidnight(to, tz));
    return { complete: counts.records >= days, allEmpty: counts.empty >= days };
  };

  /**
   * Where the walk ends: at the history start, or once the EMPTY_RUN_STOP_DAYS directly below the oldest day
   * with samples all hold records Tesla answered empty. Days a skipped slice left without a record never count.
   */
  const reachedEnd = async (): Promise<'history-start' | 'empty-run' | null> => {
    if (daysBetween(checkedFrom, historyStart) >= 0) return 'history-start';
    const first = await oldest();
    if (first === null || daysBetween(checkedFrom, first) < EMPTY_RUN_STOP_DAYS) return null;
    return (await verified(addDays(first, -EMPTY_RUN_STOP_DAYS), first)).allEmpty ? 'empty-run' : null;
  };

  /**
   * The walk reached its end. Days a skipped slice left unverified send it back to its start (bounded by
   * MAX_REVISITS) instead of finishing. The oldest day with samples becomes the history start only when every
   * day below it was verified: all of them down to the history start, or the confirmed empty run.
   */
  const finish = async (end: 'history-start' | 'empty-run') => {
    const whole = await verified(checkedFrom, startedFrom);
    if (!whole.complete && revisits < MAX_REVISITS) {
      revisits++;
      checkedFrom = startedFrom;
      nextAttemptAt = new Date(startedAt + REVISIT_DELAY_MS);
      outcome = 'revisit';
      return;
    }
    const first = await oldest();
    const installDay = formatSiteDate(site.installed, tz);
    if (first && daysBetween(installDay, first) > 0
      && (end === 'empty-run' || (await verified(historyStart, first)).complete)) {
      await store.recordHistoryStart(site.siteId, parseSiteLocalDateToMidnight(first, tz));
    }
    finished = true;
    outcome = whole.complete ? 'finished' : 'finished-unverified';
  };

  try {
    for (let slice = 0; slice < SITE_MAX_SLICES; slice++) {
      const walkEnd = await reachedEnd();
      if (walkEnd) { await finish(walkEnd); break; }
      if (now().getTime() - startedAt >= maxMs) break;
      const from = maxDay(historyStart, addDays(checkedFrom, -SLICE_DAYS));
      const start = parseSiteLocalDateToMidnight(from, tz);
      const end = parseSiteLocalDateToMidnight(checkedFrom, tz);
      const planned = await tesla.plan({ id: site.siteId, timezone: tz, installed: site.installed }, start, end);
      if (planned.length > 0) {
        const maxWindows = SITE_MAX_TESLA_DAYS - daysFilled;
        if (maxWindows <= 0) { outcome = 'partial'; break; }
        if (client === undefined) client = await tesla.createClient(site.siteId);
        if (!client) { outcome = 'no-tokens'; nextAttemptAt = new Date(startedAt + NO_TOKEN_RETRY_MS); break; }
        let filled: EnsureDataResult;
        try {
          filled = await tesla.fill(client, site.siteId, start, end, { maxWindows, maxTimeMs: Math.max(maxMs - (now().getTime() - startedAt), 1) });
        } catch (error) {
          if (error instanceof TeslaRateLimitError) {
            await store.setUserRetryAfter(site.connectionUserId, error.retryAt);
            outcome = 'rate-limited';
            break;
          }
          if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) {
            outcome = 'no-tokens';
            nextAttemptAt = new Date(startedAt + NO_TOKEN_RETRY_MS);
            break;
          }
          // Every window in the slice failed. After a few runs the walk moves past it; its days stay unverified
          // (no record), so they cannot count as empty and a revisit retries them.
          failures++;
          // A slice failure is the one outcome that would otherwise leave no trace in Axiom, so log it.
          // A deadline is not a site failure: the pass stops anyway, so it is left unlogged.
          if (!isDeadline(error)) {
            logEvent('warn', 'cron.backfill-history.site-failed', { siteId: site.siteId, error });
          }
          if (failures >= MAX_SLICE_FAILURES) { failures = 0; checkedFrom = from; outcome = 'skipped-stuck'; break; }
          outcome = 'failed';
          nextAttemptAt = new Date(startedAt + FAILURE_BACKOFF_MS * failures);
          break;
        }
        // 0/0 without completing: the site's import lock is held (today refresh, onboarding, a client fill).
        if (!filled.complete && filled.totalWindows === 0) { outcome = 'busy'; break; }
        daysFilled += filled.processedWindows;
        if (filled.processedWindows > 0) { failures = 0; oldestData = undefined; }
        if (!filled.complete) { outcome = 'partial'; break; }
      }
      checkedFrom = from;
      outcome = 'advanced';
    }
  } catch (error) {
    // A database or planning error: back off like a failed slice, and let the pass log it.
    failures++;
    outcome = 'failed';
    nextAttemptAt = new Date(startedAt + FAILURE_BACKOFF_MS * failures);
    throw error;
  } finally {
    await store.saveProgress(site.siteId, {
      checkedFrom, startedFrom, failures, revisits, nextAttemptAt, outcome, finished, now: new Date(startedAt),
    });
  }
  return { siteId: site.siteId, outcome, daysFilled, checkedFrom };
}

/** Postgres implementation of the backfill's SQL. */
export function createBackfillStore(pool: Pick<Pool, 'query'>): BackfillStore {
  return {
    isDevDatabase: () => isDevDatabase(pool),
    async databaseBytes() {
      const { rows } = await pool.query<{ bytes: string }>('SELECT pg_database_size(current_database())::text AS bytes');
      return Number(rows[0]?.bytes ?? 0);
    },
    async inlineBacklogDays(now) {
      const { rows } = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "EnergyDayArchive"
         WHERE payload IS NOT NULL AND day_end < $1::timestamptz - interval '14 days'`,
        [now],
      );
      return rows[0]?.n ?? 0;
    },
    async findSites(now, { limit, siteIds }) {
      const { rows } = await pool.query<{
        id: string; timezone: string; installed: Date; history_backfill_from: Date | null; connection_user_id: string;
        checked_from: string | null; started_from: string | null; failures: number | null; revisits: number | null;
      }>(
        `SELECT s.id, s.timezone, s.installed, s.history_backfill_from, u.id AS connection_user_id,
                b.checked_from::text AS checked_from, b.started_from::text AS started_from, b.failures, b.revisits
         FROM "Site" s
         JOIN "User" u ON u.id = ${siteConnectionUserSql()}
         LEFT JOIN "SiteHistoryBackfill" b ON b.site_id = s.id
         WHERE s.timezone IS NOT NULL
           AND b.finished_at IS NULL
           AND (b.next_attempt_at IS NULL OR b.next_attempt_at <= $1)
           AND ${usableTeslaConnectionSql()}
           AND (u.tesla_history_retry_after IS NULL OR u.tesla_history_retry_after <= $1)
           AND ($3::text[] IS NULL OR s.id = ANY($3::text[]))
           AND EXISTS (SELECT 1 FROM "EnergyDayArchive" a WHERE a.site_id = s.id AND a.status IS DISTINCT FROM 'empty')
           AND (EXISTS (SELECT 1 FROM "TariffEffectivePeriod" p WHERE p.site_id = s.id)
                OR EXISTS (SELECT 1 FROM "Tariff" t WHERE t.site_id = s.id AND t.is_current))
         ORDER BY b.last_run_at NULLS FIRST, s.id
         LIMIT $2`,
        [now, limit, siteIds],
      );
      return rows.map(r => ({
        siteId: r.id, timezone: r.timezone, installed: new Date(r.installed),
        backfillFrom: r.history_backfill_from ? new Date(r.history_backfill_from) : null,
        connectionUserId: r.connection_user_id, checkedFrom: r.checked_from, startedFrom: r.started_from,
        failures: r.failures ?? 0, revisits: r.revisits ?? 0,
      }));
    },
    async oldestDataDay(siteId) {
      const { rows } = await pool.query<{ day: Date | null }>(
        `SELECT min(day_start) AS day FROM "EnergyDayArchive" WHERE site_id = $1 AND status IS DISTINCT FROM 'empty'`,
        [siteId],
      );
      return rows[0]?.day ? new Date(rows[0].day) : null;
    },
    async dayCounts(siteId, start, end) {
      const { rows } = await pool.query<{ records: number; empty: number }>(
        `SELECT count(*)::int AS records, count(*) FILTER (WHERE status = 'empty')::int AS empty
         FROM "EnergyDayArchive" WHERE site_id = $1 AND day_start >= $2 AND day_start < $3`,
        [siteId, start, end],
      );
      return { records: rows[0]?.records ?? 0, empty: rows[0]?.empty ?? 0 };
    },
    async saveProgress(siteId, p) {
      await pool.query(
        `INSERT INTO "SiteHistoryBackfill" (site_id, checked_from, started_from, finished_at, next_attempt_at, failures, revisits,
           last_run_at, last_outcome)
         VALUES ($1, $2::date, $3::date, CASE WHEN $4 THEN $8::timestamptz END, $5, $6, $7, $8, $9)
         ON CONFLICT (site_id) DO UPDATE SET checked_from = EXCLUDED.checked_from, started_from = EXCLUDED.started_from,
           finished_at = EXCLUDED.finished_at, next_attempt_at = EXCLUDED.next_attempt_at, failures = EXCLUDED.failures,
           revisits = EXCLUDED.revisits, last_run_at = EXCLUDED.last_run_at, last_outcome = EXCLUDED.last_outcome`,
        [siteId, p.checkedFrom, p.startedFrom, p.finished, p.nextAttemptAt, p.failures, p.revisits, p.now, p.outcome],
      );
    },
    async recordHistoryStart(siteId, from) {
      await pool.query(
        `UPDATE "Site" SET history_backfill_from = $2
         WHERE id = $1 AND (history_backfill_from IS NULL OR history_backfill_from < $2)`,
        [siteId, from],
      );
    },
    async setUserRetryAfter(userId, retryAt) {
      await pool.query(
        `UPDATE "User" SET tesla_history_retry_after = GREATEST(COALESCE(tesla_history_retry_after, $2::timestamptz), $2::timestamptz)
         WHERE id = $1`,
        [userId, retryAt],
      );
    },
  };
}

/** Production Tesla wiring; the importer and client modules load lazily. */
export function defaultBackfillTesla(): BackfillTesla {
  return {
    plan: async (site, start, end) => (await import('../importer')).planMissingWindows(site, start, end),
    createClient: async siteId => (await import('../tesla-client-factory')).createTeslaClientForSite(siteId, { rateLimit: 'surface' }),
    fill: async (client, siteId, start, end, budget) => {
      const { Importer } = await import('../importer');
      return new Importer(client).ensureDataForRange(siteId, start, end, undefined, budget);
    },
  };
}
