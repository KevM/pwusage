import { pool } from '../db';
import { logEvent } from '../observability';
import { assertBucketMatchesDatabase } from './bucket-guard';
import { archiveKeyPrefix, objectStoreFromEnv } from './config';
import type { ArchiveObjectStore } from './object-store';
import { sweepTombstones } from './sweep-tombstones';

/**
 * Deletes every object under a deleted site's key prefix in this bucket (tombstoned or not), then
 * any tombstones for those keys. Returns the number of objects deleted.
 */
export async function purgeSiteObjects(
  deps: { pool: Pick<typeof pool, 'query'>; objects: ArchiveObjectStore; prefix: string },
  siteIds: string[],
): Promise<number> {
  const { objects } = deps;
  let deleted = 0;
  for (const siteId of siteIds) {
    const keys: string[] = [];
    for await (const key of objects.list(`${deps.prefix}v1/${siteId}/`)) keys.push(key);
    for (const key of keys) {
      await objects.delete(key);
      deleted++;
    }
    if (keys.length > 0) {
      await deps.pool.query(
        'DELETE FROM "ArchiveObjectTombstone" WHERE bucket = $1 AND object_key = ANY($2::text[])',
        [objects.bucket, keys],
      );
    }
  }
  return deleted;
}

/**
 * Best-effort removal of archive objects freed by a committed account/site deletion: the
 * `delete_now` tombstones, plus every object left under each deleted site's key prefix
 * (unreferenced objects the trigger never tombstoned, such as orphans of a failed archive run).
 * Skips silently when R2 is not configured, and aborts (logged) when the bucket does not match this database; failures are logged and never thrown (the daily
 * sweep retries the remaining tombstones).
 */
export async function sweepAfterDeletion(deletedSiteIds: string[] = []): Promise<void> {
  const objects = objectStoreFromEnv();
  if (!objects) return;
  try {
    await assertBucketMatchesDatabase(pool, objects, archiveKeyPrefix());
  } catch (error) {
    logEvent('warn', 'history-archive.post-delete-sweep.bucket-mismatch', { error });
    return;
  }
  try {
    const result = await sweepTombstones({ pool, objects }, { now: new Date(), onlyDeleteNow: true, limit: 500 });
    logEvent('info', 'history-archive.post-delete-sweep', result);
  } catch (error) {
    logEvent('warn', 'history-archive.post-delete-sweep.failed', { error });
  }
  if (deletedSiteIds.length === 0) return;
  try {
    const purged = await purgeSiteObjects({ pool, objects, prefix: archiveKeyPrefix() }, deletedSiteIds);
    logEvent('info', 'history-archive.site-purge', { siteIds: deletedSiteIds, purged });
  } catch (error) {
    logEvent('warn', 'history-archive.site-purge.failed', { error });
  }
}
