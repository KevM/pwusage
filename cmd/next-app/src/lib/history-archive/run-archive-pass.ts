import type { Pool } from 'pg';
import { IoDeadlineError, ioSignal } from '../io-deadline';
import { logEvent } from '../observability';
import { CompactHistoryStore } from '../prototypes/compact-history-store';
import { ArchiveBusyError, archiveMonth, findArchiveCandidates } from './archive-month';
import { findReauthRefetchDays, healMonthBeforeArchive, refetchReauthDays, type HealDeps } from './heal-before-archive';
import type { ArchiveObjectStore } from './object-store';
import { compactDayRows } from './compact-day-rows';
import { convertDayChecksums } from './convert-day-checksums';
import { buildYearFile, findYearFileCandidates } from './day-year-files';
import { findRollupCandidates, rollUpYear } from './rollup-year';
import { sweepTombstones } from './sweep-tombstones';

export interface ArchivePassSummary {
  swept: number;
  /** Day rows whose timeline moved to DayAttribution or whose latest projection was dropped (compact-day-rows.ts). */
  rowsCompacted: number;
  /** Day rows whose checksums gained their bytea twins (convert-day-checksums.ts); 0 once every row is converted. */
  checksumsConverted: number;
  reauthRefetched: number;
  monthsArchived: number;
  yearsRolledUp: number;
  /** Settled-year day files written for clients (day-year-files.ts). */
  yearFilesBuilt: number;
  /** Candidates that threw; logged and skipped so later candidates still run. */
  failed: number;
  /** Candidates another writer held (ArchiveBusyError). */
  skipped: number;
  stopped: 'done' | 'budget' | 'disabled';
}

/** The cron's I/O deadline expired: stop the pass instead of counting every remaining candidate as failed. */
function isDeadline(error: unknown): boolean {
  return error instanceof IoDeadlineError || ioSignal()?.aborted === true;
}

export const MONTH_LIMIT = 20;
export const YEAR_LIMIT = 5;
export const REAUTH_DAY_LIMIT = 50;
export const SWEEP_LIMIT = 200;
/** One statement; ~7.4k Prod rows need compacting once, so this drains them in a day of hourly passes. */
export const COMPACT_ROW_LIMIT = 1000;
/** One statement; each Prod row converts once, so the ~7.4k existing rows drain in about eight hourly passes. */
export const CHECKSUM_CONVERT_LIMIT = 1000;
/** A year roll-up reads and rewrites up to a year of days, so it only starts with this much budget left. */
export const ROLLUP_MIN_REMAINING_MS = 25_000;
export const YEAR_FILE_LIMIT = 10;
/** A year file reads, decodes and gzips a year of days, so it only starts with this much budget left. */
export const YEAR_FILE_MIN_REMAINING_MS = 10_000;

/** The units of work, replaceable in unit tests. */
export interface ArchivePassFns {
  sweepTombstones: typeof sweepTombstones;
  compactDayRows: typeof compactDayRows;
  convertDayChecksums: typeof convertDayChecksums;
  findReauthRefetchDays: typeof findReauthRefetchDays;
  refetchReauthDays: typeof refetchReauthDays;
  findArchiveCandidates: typeof findArchiveCandidates;
  healMonthBeforeArchive: typeof healMonthBeforeArchive;
  archiveMonth: typeof archiveMonth;
  findRollupCandidates: typeof findRollupCandidates;
  rollUpYear: typeof rollUpYear;
  findYearFileCandidates: typeof findYearFileCandidates;
  buildYearFile: typeof buildYearFile;
}

export const defaultArchivePassFns: ArchivePassFns = {
  sweepTombstones, compactDayRows, convertDayChecksums, findReauthRefetchDays, refetchReauthDays, findArchiveCandidates,
  healMonthBeforeArchive, archiveMonth, findRollupCandidates, rollUpYear, findYearFileCandidates, buildYearFile,
};

export interface ArchivePassDeps {
  pool: Pool;
  objects: ArchiveObjectStore;
  heal: HealDeps;
  prefix: string;
  now: () => Date;
  fns?: Partial<ArchivePassFns>;
}

/**
 * One archive pass: sweep tombstones, compact a batch of day rows, convert a batch of checksums, refetch re-authorized days, archive months (heal first),
 * then optionally roll years up, then write settled-year day files. Stops starting new work once `budgetMs` is spent. A failing
 * candidate is logged and counted, never fatal.
 */
export async function runArchivePass(
  deps: ArchivePassDeps,
  opts: { siteIds: string[] | null; rollup: boolean; budgetMs: number },
): Promise<ArchivePassSummary> {
  const { pool, objects, heal, prefix, now } = deps;
  const fns: ArchivePassFns = { ...defaultArchivePassFns, ...deps.fns };
  const startedAt = now().getTime();
  const remainingMs = () => opts.budgetMs - (now().getTime() - startedAt);
  const summary: ArchivePassSummary = {
    swept: 0, rowsCompacted: 0, checksumsConverted: 0, reauthRefetched: 0, monthsArchived: 0, yearsRolledUp: 0, yearFilesBuilt: 0, failed: 0, skipped: 0, stopped: 'done',
  };
  const outOfBudget = () => {
    if (remainingMs() > 0) return false;
    summary.stopped = 'budget';
    return true;
  };

  try {
    summary.swept = (await fns.sweepTombstones({ pool, objects }, { now: now(), limit: SWEEP_LIMIT })).deleted;
  } catch (error) {
    if (isDeadline(error)) throw error;
    summary.failed++;
    logEvent('error', 'cron.archive-history.sweep-failed', { error });
  }

  try {
    summary.rowsCompacted = await fns.compactDayRows(pool, { limit: COMPACT_ROW_LIMIT });
  } catch (error) {
    if (isDeadline(error)) throw error;
    summary.failed++;
    logEvent('error', 'cron.archive-history.compact-failed', { error });
  }

  try {
    summary.checksumsConverted = await fns.convertDayChecksums(pool, { limit: CHECKSUM_CONVERT_LIMIT });
  } catch (error) {
    if (isDeadline(error)) throw error;
    summary.failed++;
    logEvent('error', 'cron.archive-history.checksum-conversion-failed', { error });
  }

  const reauth = await fns.findReauthRefetchDays(pool, { limit: REAUTH_DAY_LIMIT, siteIds: opts.siteIds });
  for (const { siteId, days } of reauth) {
    if (outOfBudget()) return summary;
    try {
      const result = await fns.refetchReauthDays(heal, siteId, days, { now: now(), maxTimeMs: remainingMs() });
      if (result === 'budget') { summary.stopped = 'budget'; return summary; }
      if (result === 'retry') { summary.skipped++; continue; }
      summary.reauthRefetched += days.length;
    } catch (error) {
      if (isDeadline(error)) throw error;
      summary.failed++;
      logEvent('error', 'cron.archive-history.candidate-failed', { siteId, period: 'reauth-refetch', error });
    }
  }

  const store = new CompactHistoryStore(pool, undefined, undefined, objects);
  const months = await fns.findArchiveCandidates(pool, now(), { limit: MONTH_LIMIT, siteIds: opts.siteIds });
  for (const candidate of months) {
    if (outOfBudget()) return summary;
    try {
      const healed = await fns.healMonthBeforeArchive(heal, candidate, { now: now(), maxTimeMs: remainingMs() });
      if (healed === 'budget') { summary.stopped = 'budget'; return summary; }
      // Busy lock or failed requests: this month waits for a later pass; the others carry on.
      if (healed === 'retry') { summary.skipped++; continue; }
      await fns.archiveMonth({ store, objects, prefix }, candidate);
      summary.monthsArchived++;
    } catch (error) {
      if (isDeadline(error)) throw error;
      if (error instanceof ArchiveBusyError) { summary.skipped++; continue; }
      summary.failed++;
      logEvent('error', 'cron.archive-history.candidate-failed', {
        siteId: candidate.siteId, period: candidate.monthStart.toISOString(), error,
      });
    }
  }

  if (opts.rollup && !(await rollUpYears(deps, fns, store, opts.siteIds, summary, remainingMs))) return summary;
  await buildYearFiles(deps, fns, store, opts.siteIds, summary, remainingMs);
  return summary;
}

type Remaining = () => number;

/** False when the pass must stop (budget). */
async function rollUpYears(
  deps: ArchivePassDeps, fns: ArchivePassFns, store: CompactHistoryStore, siteIds: string[] | null,
  summary: ArchivePassSummary, remainingMs: Remaining,
): Promise<boolean> {
  const { pool, objects, prefix, now } = deps;
  const years = await fns.findRollupCandidates(pool, now(), { limit: YEAR_LIMIT, siteIds });
  for (const candidate of years) {
    if (remainingMs() < ROLLUP_MIN_REMAINING_MS) { summary.stopped = 'budget'; return remainingMs() > 0; }
    try {
      await fns.rollUpYear({ store, objects, prefix }, candidate);
      summary.yearsRolledUp++;
    } catch (error) {
      if (isDeadline(error)) throw error;
      if (error instanceof ArchiveBusyError) { summary.skipped++; continue; }
      summary.failed++;
      logEvent('error', 'cron.archive-history.candidate-failed', {
        siteId: candidate.siteId, period: String(candidate.year), error,
      });
    }
  }
  return true;
}

async function buildYearFiles(
  deps: ArchivePassDeps, fns: ArchivePassFns, store: CompactHistoryStore, siteIds: string[] | null,
  summary: ArchivePassSummary, remainingMs: Remaining,
): Promise<void> {
  const { pool, objects, prefix, now } = deps;
  if (remainingMs() < YEAR_FILE_MIN_REMAINING_MS) { summary.stopped = 'budget'; return; }
  const years = await fns.findYearFileCandidates(pool, now(), { limit: YEAR_FILE_LIMIT, siteIds, bucket: objects.bucket });
  for (const candidate of years) {
    if (remainingMs() < YEAR_FILE_MIN_REMAINING_MS) { summary.stopped = 'budget'; return; }
    try {
      const result = await fns.buildYearFile({ pool, store, objects, prefix, now: now() }, candidate);
      if (result.status === 'written') summary.yearFilesBuilt++;
      else summary.skipped++;
    } catch (error) {
      if (isDeadline(error)) throw error;
      summary.failed++;
      logEvent('error', 'cron.archive-history.candidate-failed', {
        siteId: candidate.siteId, period: `${candidate.year} day file`, error,
      });
    }
  }
}
