import type { Pool } from 'pg';
import type { ArchivePassSummary } from './run-archive-pass';

/**
 * After a pass that found nothing to do, the hourly job skips the app until this long has passed
 * (unless `archive_history_due()` sees new work first), so the route still runs about once a day.
 * 23 hours rather than 24 so the daily run never slips past the same :43 slot.
 */
export const ARCHIVE_IDLE_RECHECK_SECONDS = 23 * 3600;

/** The pass did work or stopped before finishing, so the next hourly slot should run it again. */
export function archivePassLeftWork(summary: ArchivePassSummary): boolean {
  return summary.stopped !== 'done' || summary.failed > 0 || summary.skipped > 0
    || summary.swept + summary.rowsCompacted + summary.reauthRefetched + summary.monthsArchived
      + summary.yearsRolledUp + summary.yearFilesBuilt > 0;
}

/**
 * Records when the hourly `archive-history-trigger` should next call the app regardless of the
 * database checks in `archive_history_due()` (db-migrations/20261212081731_archive_history_gate.sql):
 * at the next slot after a pass with work, otherwise a day later.
 */
export async function recordArchivePass(pool: Pick<Pool, 'query'>, summary: ArchivePassSummary): Promise<void> {
  const delaySeconds = archivePassLeftWork(summary) ? 0 : ARCHIVE_IDLE_RECHECK_SECONDS;
  await pool.query(
    `INSERT INTO "ArchiveHistorySchedule" (id, next_run_at, updated_at)
     VALUES (1, now() + make_interval(secs => $1), now())
     ON CONFLICT (id) DO UPDATE SET next_run_at = EXCLUDED.next_run_at, updated_at = EXCLUDED.updated_at`,
    [delaySeconds],
  );
}
