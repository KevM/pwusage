import type { Pool } from 'pg';

/**
 * A row still to compact: a timeline held inline (written before `DayAttribution` existed), or a
 * latest-sample projection on a day whose payload is archived. Legacy `v1-conversion:<uuid>`
 * timelines stay inline: each is unique to its day, so sharing would save nothing.
 */
export const UNCOMPACTED_DAY_SQL = `((attribution IS NOT NULL AND attribution->>'timelineRevision' NOT LIKE 'v1-conversion:%')
    OR (latest_metadata IS NOT NULL AND archive_object IS NOT NULL))`;

/**
 * Compacts up to `limit` day rows in one statement and returns how many changed: moves each inline
 * timeline into `DayAttribution` (shared by content) and drops the latest-sample projection of
 * archived days. Reads are unchanged: `day_attribution_of` resolves either form, and the latest
 * readers decode an archived day's payload when it has no projection.
 *
 * Idempotent and resumable. Rows another writer holds are skipped (`SKIP LOCKED`) and picked up by
 * the next call. Spec: docs/superpowers/specs/2026-12-01-day-row-footprint-design.md.
 */
export async function compactDayRows(pool: Pool, opts: { limit: number }): Promise<number> {
  if (!Number.isSafeInteger(opts.limit) || opts.limit < 1) throw new Error('Invalid compaction limit');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    const result = await client.query(
      `WITH picked AS (
         SELECT site_id, day_start FROM "EnergyDayArchive"
         WHERE ${UNCOMPACTED_DAY_SQL}
         ORDER BY site_id, day_start LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE "EnergyDayArchive" a SET
         attribution_id = CASE WHEN a.attribution IS NOT NULL AND a.attribution->>'timelineRevision' NOT LIKE 'v1-conversion:%'
           THEN public.intern_day_attribution(a.attribution) ELSE a.attribution_id END,
         attribution = CASE WHEN a.attribution->>'timelineRevision' NOT LIKE 'v1-conversion:%' THEN NULL ELSE a.attribution END,
         latest_metadata = CASE WHEN a.archive_object IS NOT NULL THEN NULL ELSE a.latest_metadata END,
         latest_checksum = CASE WHEN a.archive_object IS NOT NULL THEN NULL ELSE a.latest_checksum END,
         latest_checksum_bin = CASE WHEN a.archive_object IS NOT NULL THEN NULL ELSE a.latest_checksum_bin END
       FROM picked p
       WHERE a.site_id = p.site_id AND a.day_start = p.day_start`,
      [opts.limit],
    );
    await client.query('COMMIT');
    return result.rowCount ?? 0;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
