import { pool } from '../db';
import { logEvent } from '../observability';
import { objectStoreFromEnv } from './config';
import { sweepTombstones } from './sweep-tombstones';

/**
 * Best-effort removal of archive objects freed by a committed account/site deletion.
 * Skips silently when R2 is not configured; failures are logged and never thrown (the
 * daily sweep retries the remaining tombstones).
 */
export async function sweepAfterDeletion(): Promise<void> {
  const objects = objectStoreFromEnv();
  if (!objects) return;
  try {
    const result = await sweepTombstones({ pool, objects }, { now: new Date(), onlyDeleteNow: true, limit: 500 });
    logEvent('info', 'history-archive.post-delete-sweep', result);
  } catch (error) {
    logEvent('warn', 'history-archive.post-delete-sweep.failed', { error });
  }
}
