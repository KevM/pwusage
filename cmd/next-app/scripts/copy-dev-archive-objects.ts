/**
 * Dev-copy step (CI verify-db job, after "Run Migrations on Dev"): carries the archive
 * objects the copied day records point at from the prod bucket into the dev bucket,
 * repoints those rows, drops tombstones naming any other bucket, and sweeps the dev bucket of
 * keys no Dev row references (day records, or settled-year day files once SiteDayYearFile exists).
 * Docs: docs/dev-database-copy.md.
 *
 * Writes only to the dev bucket and the Dev database (DATABASE_URL must be the dev
 * URL; the step maps DEV_DATABASE_URL onto it). Prod's bucket is only read.
 *
 *   R2_ACCOUNT_ID, R2_PROD_READ_ACCESS_KEY_ID, R2_PROD_READ_SECRET_ACCESS_KEY,
 *   R2_DEV_ACCESS_KEY_ID, R2_DEV_SECRET_ACCESS_KEY,
 *   R2_PROD_BUCKET (pwusage-history-prod), R2_DEV_BUCKET (pwusage-history-dev)
 *
 *   npx tsx scripts/copy-dev-archive-objects.ts
 */
import type { ArchiveObjectStore } from '../src/lib/history-archive/object-store';

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;

export async function copyDevArchiveObjects(deps: {
  query: Query;
  prod: ArchiveObjectStore;
  dev: ArchiveObjectStore;
}): Promise<{ copied: number; alreadyPresent: number; rewrittenRows: number; droppedTombstones: number; swept: number }> {
  const { query, prod, dev } = deps;
  if (prod.bucket === dev.bucket) {
    throw new Error(`Refusing to run: prod and dev buckets are the same (${prod.bucket})`);
  }

  // 1. Objects the copied rows reference in the prod bucket. Every one is copied
  // before any row is repointed, so a failure leaves rows on the prod bucket.
  const { rows: objects } = await query(
    `SELECT DISTINCT archive_object FROM "EnergyDayArchive" WHERE archive_bucket = $1 AND archive_object IS NOT NULL`,
    [prod.bucket],
  );
  let copied = 0;
  let alreadyPresent = 0;
  for (const { archive_object: key } of objects as { archive_object: string }[]) {
    const head = await prod.head(key);
    if (!head) throw new Error(`Prod object ${key} is referenced by a copied row but missing from ${prod.bucket}`);
    const existing = await dev.head(key);
    if (existing) {
      // Never overwrite: a same-named object of another size is not the object the rows point at.
      if (existing.size !== head.size) {
        throw new Error(`Dev object ${key} already exists with size ${existing.size}, but prod has ${head.size}; refusing to overwrite`);
      }
      alreadyPresent++;
      continue;
    }
    await dev.put(key, await prod.getRange(key, 0, head.size));
    copied++;
  }

  // 2. Repoint the rows at the dev bucket.
  const update = await query(
    `UPDATE "EnergyDayArchive" SET archive_bucket = $1 WHERE archive_bucket = $2`,
    [dev.bucket, prod.bucket],
  );
  const rewrittenRows = update.rowCount ?? 0;

  // 3. Drop every tombstone outside the dev bucket: prod's own deletion queue came over with the
  // data, and the repoint above tombstoned each old prod-bucket name. Dev's sweep only touches
  // its own bucket, but no Dev row should ever ask for a prod object to be deleted.
  const dropped = await query(`DELETE FROM "ArchiveObjectTombstone" WHERE bucket <> $1`, [dev.bucket]);
  const droppedTombstones = dropped.rowCount ?? 0;

  // 4. Sweep: delete every dev key no Dev row references, `dev/` keys included
  // (the Dev app's own objects from before this copy replaced its rows).
  const { rows: referencedRows } = await query(
    `SELECT DISTINCT archive_object FROM "EnergyDayArchive" WHERE archive_bucket = $1 AND archive_object IS NOT NULL`,
    [dev.bucket],
  );
  const referenced = new Set((referencedRows as { archive_object: string }[]).map((r) => r.archive_object));
  // Settled-year day files (SiteDayYearFile, once that table exists) are references too, so a file
  // Dev builds while this step runs keeps its object. Rows naming prod's bucket protect nothing here.
  const { rows: yearFileTable } = await query(`SELECT to_regclass('public."SiteDayYearFile"') IS NOT NULL AS present`);
  if (yearFileTable[0]?.present === true) {
    const { rows: yearFiles } = await query(`SELECT object_key FROM "SiteDayYearFile" WHERE bucket = $1`, [dev.bucket]);
    for (const { object_key: key } of yearFiles as { object_key: string }[]) referenced.add(key);
  }
  const stale: string[] = [];
  for await (const key of dev.list('')) if (!referenced.has(key)) stale.push(key);
  for (const key of stale) await dev.delete(key);

  return { copied, alreadyPresent, rewrittenRows, droppedTombstones, swept: stale.length };
}

async function main() {
  const env = process.env;
  const { R2_ACCOUNT_ID: accountId, R2_PROD_READ_ACCESS_KEY_ID: prodKey, R2_PROD_READ_SECRET_ACCESS_KEY: prodSecret,
    R2_DEV_ACCESS_KEY_ID: devKey, R2_DEV_SECRET_ACCESS_KEY: devSecret } = env;
  if (!accountId || !prodKey || !prodSecret || !devKey || !devSecret) {
    console.log('::notice::R2 secrets are not set; skipping the archive object copy (archiving not enabled yet).');
    return;
  }
  const { R2ObjectStore } = await import('../src/lib/history-archive/r2-object-store');
  const prod = new R2ObjectStore({ accountId, accessKeyId: prodKey, secretAccessKey: prodSecret,
    bucket: env.R2_PROD_BUCKET || 'pwusage-history-prod' });
  const dev = new R2ObjectStore({ accountId, accessKeyId: devKey, secretAccessKey: devSecret,
    bucket: env.R2_DEV_BUCKET || 'pwusage-history-dev' });
  const { pool } = await import('../src/lib/db');
  try {
    // Fail closed unless this is the dev database (same marker as assert-dev-database.sql).
    const marker = await pool.query(`SELECT to_regclass('pwusage_env.environment') AS t`);
    if (!marker.rows[0]?.t) throw new Error('Refusing to run: this database is not marked as a dev database');
    const dev_ = await pool.query(`SELECT 1 FROM pwusage_env.environment WHERE name = 'dev'`);
    if (dev_.rowCount !== 1) throw new Error('Refusing to run: this database is not marked as a dev database');
    const result = await copyDevArchiveObjects({ query: (sql, params) => pool.query(sql, params), prod, dev });
    console.log(JSON.stringify(result));
  } finally {
    await pool.end();
  }
}

if (process.argv[1]?.endsWith('copy-dev-archive-objects.ts')) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
