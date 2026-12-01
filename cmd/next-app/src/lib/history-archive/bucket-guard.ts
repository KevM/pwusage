import type { Pool } from 'pg';
import type { ArchiveObjectStore } from './object-store';

export const DEFAULT_DEV_BUCKET = 'pwusage-history-dev';
export const DEFAULT_PROD_BUCKET = 'pwusage-history-prod';
export const DEV_KEY_PREFIX = 'dev/';

/** Same marker scripts/assert-dev-database.sql requires: pwusage_env.environment has a 'dev' row. */
export async function isDevDatabase(pool: Pick<Pool, 'query'>): Promise<boolean> {
  // Separate statements: relations resolve at parse time, so the table must not be named unless it exists.
  const marker = await pool.query<{ present: boolean }>(`SELECT to_regclass('pwusage_env.environment') IS NOT NULL AS present`);
  if (marker.rows[0]?.present !== true) return false;
  const { rows } = await pool.query<{ dev: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pwusage_env.environment WHERE name = 'dev') AS dev`,
  );
  return rows[0]?.dev === true;
}

/**
 * Refuses to run an archive pass against the wrong bucket: a dev-marked database must use the dev
 * bucket and the `dev/` key prefix, and an unmarked (prod) database must never use the dev bucket.
 * The dev database also refuses the prod bucket by name (`R2_PROD_BUCKET`, default
 * `pwusage-history-prod`), so a mis-set `R2_DEV_BUCKET` cannot point Dev's writes or sweeps at it.
 * Call before any work, from every entry point.
 */
export async function assertBucketMatchesDatabase(
  pool: Pick<Pool, 'query'>,
  objects: Pick<ArchiveObjectStore, 'bucket'>,
  prefix: string,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const devBucket = env.R2_DEV_BUCKET || DEFAULT_DEV_BUCKET;
  if (await isDevDatabase(pool)) {
    const prodBucket = env.R2_PROD_BUCKET || DEFAULT_PROD_BUCKET;
    if (objects.bucket === prodBucket) {
      throw new Error(`Refusing to run: this is the dev database but the archive bucket is the prod bucket ${prodBucket}`);
    }
    if (objects.bucket !== devBucket) {
      throw new Error(`Refusing to run: this is the dev database but the archive bucket is ${objects.bucket}, not ${devBucket}`);
    }
    if (!prefix.startsWith(DEV_KEY_PREFIX)) {
      throw new Error(`Refusing to run: this is the dev database but the archive key prefix is '${prefix}', not '${DEV_KEY_PREFIX}'`);
    }
  } else if (objects.bucket === devBucket) {
    throw new Error(`Refusing to run: the archive bucket is the dev bucket ${devBucket} but this database is not marked dev`);
  }
}
