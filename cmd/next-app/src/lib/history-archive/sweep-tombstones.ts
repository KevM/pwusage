import type { Pool } from 'pg';
import type { ArchiveObjectStore } from './object-store';

export const TOMBSTONE_DELAY_DAYS = 90;

/**
 * Deletes R2 objects no EnergyDayArchive row references any more: tombstones flagged
 * `delete_now` (account deletion) at once, others once they are TOMBSTONE_DELAY_DAYS old.
 * Only the store's own bucket is touched. References are re-checked in SQL right before
 * each delete, so an object that became referenced again is kept and its tombstone cleared.
 * The object goes first, then the tombstone: a crash in between leaves a tombstone to retry.
 */
export async function sweepTombstones(
  deps: { pool: Pool; objects: ArchiveObjectStore },
  opts: { now: Date; onlyDeleteNow?: boolean; limit: number },
): Promise<{ deleted: number; skipped: number }> {
  const { pool, objects } = deps;
  const cutoff = new Date(opts.now.getTime() - TOMBSTONE_DELAY_DAYS * 86_400_000);
  const { rows } = await pool.query<{ object_key: string }>(
    `SELECT object_key FROM "ArchiveObjectTombstone"
     WHERE bucket = $1 AND (delete_now OR ($2::boolean = false AND unreferenced_at < $3))
     ORDER BY unreferenced_at, object_key
     LIMIT $4`,
    [objects.bucket, opts.onlyDeleteNow === true, cutoff, opts.limit],
  );

  let deleted = 0;
  let skipped = 0;
  for (const { object_key: key } of rows) {
    // Atomically drop the tombstone only when something references the object (keep it).
    const referenced = await pool.query(
      `DELETE FROM "ArchiveObjectTombstone" t
       WHERE t.bucket = $1 AND t.object_key = $2
         AND EXISTS (SELECT 1 FROM "EnergyDayArchive" a
                     WHERE a.archive_bucket = t.bucket AND a.archive_object = t.object_key)`,
      [objects.bucket, key],
    );
    if (referenced.rowCount) {
      skipped++;
      continue;
    }
    await objects.delete(key);
    await pool.query(
      `DELETE FROM "ArchiveObjectTombstone" t
       WHERE t.bucket = $1 AND t.object_key = $2
         AND NOT EXISTS (SELECT 1 FROM "EnergyDayArchive" a
                         WHERE a.archive_bucket = t.bucket AND a.archive_object = t.object_key)`,
      [objects.bucket, key],
    );
    deleted++;
  }
  return { deleted, skipped };
}
