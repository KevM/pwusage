import type { ArchiveObjectStore } from './object-store';
import { R2ObjectStore } from './r2-object-store';

export function historyArchiveEnabled(): boolean {
  return process.env.HISTORY_ARCHIVE_ENABLED === 'true';
}

/** Key prefix inside the bucket; 'dev/' in Dev/beta. */
export function archiveKeyPrefix(): string {
  return process.env.HISTORY_ARCHIVE_KEY_PREFIX ?? '';
}

/** Comma-separated site ids to archive; null = all sites. */
export function archiveSiteAllowlist(): string[] | null {
  return siteIdList(process.env.HISTORY_ARCHIVE_SITE_IDS);
}

function siteIdList(raw: string | undefined): string[] | null {
  if (!raw) return null;
  const ids = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.length > 0 ? ids : null;
}

export function yearRollupEnabled(): boolean {
  return process.env.HISTORY_ARCHIVE_YEAR_ROLLUP === 'true';
}

/** Kill switch for the walk back to install (`/api/cron/backfill-history`). Never set on Dev/beta. */
export function historyBackfillEnabled(): boolean {
  return process.env.HISTORY_BACKFILL_ENABLED === 'true';
}

/** Comma-separated site ids to backfill (staged rollout); null = all sites. */
export function backfillSiteAllowlist(): string[] | null {
  return siteIdList(process.env.HISTORY_BACKFILL_SITE_IDS);
}

const DEFAULT_BACKFILL_MAX_DB_MB = 220;

/** Backfill stops while `pg_database_size` is above this (`HISTORY_BACKFILL_MAX_DB_MB`, default 220). */
export function backfillMaxDbBytes(): number {
  const mb = Number(process.env.HISTORY_BACKFILL_MAX_DB_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_BACKFILL_MAX_DB_MB) * 1024 * 1024;
}

let cached: { key: string; store: ArchiveObjectStore } | null = null;

/**
 * R2 store from env, or null when any credential/bucket var is missing. The store (and its S3
 * client and connection pool) is reused while the env stays the same.
 */
export function objectStoreFromEnv(): ArchiveObjectStore | null {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_HISTORY_BUCKET;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  const key = JSON.stringify([accountId, accessKeyId, secretAccessKey, bucket]);
  if (cached?.key !== key) cached = { key, store: new R2ObjectStore({ accountId, accessKeyId, secretAccessKey, bucket }) };
  return cached.store;
}
