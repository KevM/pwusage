import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { Pool, PoolClient } from 'pg';
import { parseSiteLocalDateToMidnight } from '../date-utils';
import { dayRecordJson } from '../day-records';
import type { DayYearFileBody } from '../day-year-files-contract';
import { DAY_GAP_HEAL_DAYS } from '../prototypes/day-attribution';
import type { CompactHistoryStore } from '../prototypes/compact-history-store';
import { siteAuthRestoredSql, siteConnectionUserSql } from '../site-outage-sql';
import { checksumHexSql } from './checksum-columns';
import { ObjectExistsError, type ArchiveObjectStore } from './object-store';

/*
 * Settled site-years as gzipped `/days` day-record files in R2, for clients to download through
 * short-lived signed URLs. Design: docs/superpowers/specs/2026-11-30-day-year-files-design.md.
 *
 * A file row is valid only while its `source_digest` equals the year's current row digest, which
 * covers every input to `dayRecordJson`. Readers check it in the same query, so no writer has to
 * invalidate anything.
 */

/** Bump when `dayRecordJson`, the decoder or the body shape changes: every file is rebuilt. */
export const YEAR_FILE_SCHEMA = 1;
/** Signed links in a manifest live this long. */
export const YEAR_FILE_URL_SECONDS = 300;
export const YEAR_FILE_CONTENT_TYPE = 'application/gzip';
/** A leap year plus slack: the read limit for one site-year. */
const MAX_YEAR_DAYS = 370;
const SITE_ID = /^[A-Za-z0-9_-]+$/;

export interface YearFileCandidate {
    siteId: string;
    timezone: string;
    year: number;
    digest: string;
}

export interface DayYearFileRow {
    year: number;
    objectKey: string;
    sha256: string;
    bytes: number;
    dayCount: number;
    digest: string;
}

/** `{prefix}v1/{siteId}/days/`: the folder holding every year file of one site. */
export function dayYearFileFolder(o: { prefix: string; siteId: string }): string {
    if (!SITE_ID.test(o.siteId)) throw new Error('Invalid site id for a year file key');
    return `${o.prefix}v1/${o.siteId}/days/`;
}

/** `{prefix}v1/{siteId}/days/{yyyy}.`: every key (current or superseded) of one site-year. */
export function dayYearFilePrefix(o: { prefix: string; siteId: string; year: number }): string {
    if (!Number.isInteger(o.year)) throw new Error('Invalid year');
    return `${dayYearFileFolder(o)}${o.year}.`;
}

/** Content-addressed: a key's bytes never change, so a signed URL returns the listed bytes or a 404. */
export function dayYearFileKey(o: { prefix: string; siteId: string; year: number; sha256: string }): string {
    return `${dayYearFilePrefix(o)}${o.sha256.slice(0, 16)}.json.gz`;
}

/** Deterministic gzip of the body JSON (Node writes mtime 0), and the SHA-256 of those bytes. */
export function encodeDayYearFile(body: DayYearFileBody): { bytes: Buffer; sha256: string } {
    const bytes = gzipSync(Buffer.from(JSON.stringify(body), 'utf8'), { level: 9 });
    return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/**
 * Per site-year: day count, Postgres-inline non-empty days, whether the year is settled, and the
 * digest of every `dayRecordJson` input. `$1` now, `$2` site ids (null = all), `$3` schema.
 * The empty-day settled flag mirrors `CompactHistoryStore.getEmptyDays` (it drives `final`).
 */
function siteYearsSql(): string {
    return `site_years AS (
       SELECT a.site_id, s.timezone,
              extract(year FROM date_trunc('year', a.day_start AT TIME ZONE s.timezone))::int AS year,
              date_trunc('year', a.day_start AT TIME ZONE s.timezone) AS local_year,
              count(*)::int AS day_count,
              count(*) FILTER (WHERE a.status IS DISTINCT FROM 'empty'
                               AND (a.payload IS NOT NULL OR a.archive_object IS NULL))::int AS inline,
              md5($3::text || ':' || string_agg(
                  (extract(epoch FROM a.day_start) * 1000)::bigint::text || '|' || a.status || '|'
                  || coalesce(${checksumHexSql('payload_checksum', 'a.')}, '') || '|'
                  || coalesce(((extract(epoch FROM a.fetched_at) * 1000)::bigint)::text, '') || '|'
                  || CASE WHEN a.status = 'empty' THEN
                       (a.fetched_at >= a.day_end
                        AND GREATEST(a.day_end, ${siteAuthRestoredSql()}) < $1::timestamptz - make_interval(days => ${DAY_GAP_HEAL_DAYS}))::text
                     ELSE '' END,
                  ',' ORDER BY a.day_start)) AS digest
       FROM "EnergyDayArchive" a
       JOIN "Site" s ON s.id = a.site_id
       LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()}
       WHERE a.status IS NOT NULL AND ($2::text[] IS NULL OR a.site_id = ANY($2::text[]))
       GROUP BY a.site_id, s.timezone, local_year
     )`;
}

/** The year ended at or before the site midnight DAY_GAP_HEAL_DAYS ago (the archive's settled rule). */
const SETTLED_SQL = `(y.local_year + interval '1 year') AT TIME ZONE y.timezone
    <= date_trunc('day', ($1::timestamptz - make_interval(days => ${DAY_GAP_HEAL_DAYS})) AT TIME ZONE y.timezone) AT TIME ZONE y.timezone`;

/**
 * Settled site-years whose non-empty days are all archived and that have no file in `bucket`, or
 * one built from different rows. Oldest first. One query over row metadata; no payload bytes.
 */
export async function findYearFileCandidates(
    pool: Pool,
    now: Date,
    opts: { limit: number; siteIds: string[] | null; bucket: string },
): Promise<YearFileCandidate[]> {
    const { rows } = await pool.query<{ site_id: string; timezone: string; year: number; digest: string }>(
        `WITH ${siteYearsSql()}
         SELECT y.site_id, y.timezone, y.year, y.digest
         FROM site_years y
         LEFT JOIN "SiteDayYearFile" f ON f.site_id = y.site_id AND f.year = y.year AND f.bucket = $4
         WHERE y.inline = 0 AND ${SETTLED_SQL}
           AND (f.site_id IS NULL OR f.source_digest <> y.digest)
         ORDER BY y.local_year, y.site_id
         LIMIT $5`,
        [now, opts.siteIds, YEAR_FILE_SCHEMA, opts.bucket, opts.limit],
    );
    return rows.map(r => ({ siteId: r.site_id, timezone: r.timezone, year: r.year, digest: r.digest }));
}

/** A site's year files in `bucket` that still match their year's rows, oldest first. */
export async function readCurrentYearFiles(pool: Pool, siteId: string, bucket: string, now: Date): Promise<DayYearFileRow[]> {
    const { rows } = await pool.query<{ year: number; object_key: string; sha256: string; bytes: number; day_count: number; digest: string }>(
        `WITH ${siteYearsSql()}
         SELECT f.year, f.object_key, f.sha256, f.bytes, f.day_count, y.digest
         FROM "SiteDayYearFile" f
         JOIN site_years y ON y.site_id = f.site_id AND y.year = f.year AND y.digest = f.source_digest
         WHERE f.site_id = $4 AND f.bucket = $5
         ORDER BY f.year`,
        [now, [siteId], YEAR_FILE_SCHEMA, siteId, bucket],
    );
    return rows.map(r => ({
        year: r.year, objectKey: r.object_key, sha256: r.sha256, bytes: r.bytes, dayCount: r.day_count, digest: r.digest,
    }));
}

export interface BuildYearFileDeps {
    pool: Pool;
    store: CompactHistoryStore;
    objects: ArchiveObjectStore;
    prefix: string;
    now: Date;
    /** Test hook: runs after the object is written, before its row is recorded. */
    beforeRecord?: () => Promise<void>;
}

export type BuildYearFileResult =
    | { status: 'written'; key: string; bytes: number; days: number; removed: number }
    /** A day changed while building; the next pass rebuilds. */
    | { status: 'changed' }
    /** Another pass is building this site-year; it publishes. */
    | { status: 'busy' };

/**
 * Encodes one site-year's stored days exactly as `/days` serves them, puts the object
 * (create-only, content-addressed) and records it only if the year's digest is still the
 * candidate's; then deletes the year's keys the committed row does not reference (superseded
 * files, crash orphans, or this build's object when a day changed mid-build).
 * Both steps hold a per site-year transaction advisory lock, so overlapping passes can't
 * interleave a publish with another builder's cleanup; a pass that finds it held answers `busy`.
 * Cleanup runs only after the publish committed, so a failed commit never costs the row its object.
 */
export async function buildYearFile(deps: BuildYearFileDeps, c: YearFileCandidate): Promise<BuildYearFileResult> {
    const published = await withYearLock(deps, c, db => publishYearFile(deps, db, c));
    if (published === 'busy') return { status: 'busy' };
    const removed = await withYearLock(deps, c, db => removeUnreferencedKeys(deps, db, c, published.key));
    if (published.status === 'changed') return { status: 'changed' };
    return { ...published, removed: removed === 'busy' ? 0 : removed };
}

/**
 * Runs `fn` in a transaction holding the site-year's advisory lock, or answers `busy`.
 * Transaction-scoped on purpose: Prod reaches Postgres through Supavisor in transaction mode, where a
 * backend is only this client's inside a transaction, so a session lock and a later unlock could land
 * on different backends. COMMIT or ROLLBACK releases it.
 */
async function withYearLock<T>(deps: BuildYearFileDeps, c: YearFileCandidate, fn: (db: PoolClient) => Promise<T>): Promise<T | 'busy'> {
    const client = await deps.pool.connect();
    try {
        await client.query('BEGIN');
        try {
            const { rows } = await client.query<{ locked: boolean }>(
                `SELECT pg_try_advisory_xact_lock(hashtext('SiteDayYearFile'), hashtext($1)) AS locked`,
                [`${c.siteId}:${c.year}:${deps.objects.bucket}`]);
            const result = rows[0]?.locked ? await fn(client) : 'busy' as const;
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        }
    } finally {
        client.release();
    }
}

type Published =
    | { status: 'written'; key: string; bytes: number; days: number }
    | { status: 'changed'; key: string };

async function publishYearFile(deps: BuildYearFileDeps, db: PoolClient, c: YearFileCandidate): Promise<Published> {
    const { store, objects, prefix, now } = deps;
    const start = parseSiteLocalDateToMidnight(`${c.year}-01-01`, c.timezone);
    const end = parseSiteLocalDateToMidnight(`${c.year + 1}-01-01`, c.timezone);
    const days = await store.readEnergyDays(c.siteId, start, end, null, MAX_YEAR_DAYS);
    const empties = await store.getEmptyDays(c.siteId, start, end, now);
    const settledEmpty = new Set(empties.filter(e => e.settled).map(e => +e.dayStart));
    const body: DayYearFileBody = {
        version: 1, timeZone: c.timezone, year: c.year,
        days: days.map(day => dayRecordJson(day, c.timezone, settledEmpty)),
    };
    const encoded = encodeDayYearFile(body);
    const key = dayYearFileKey({ prefix, siteId: c.siteId, year: c.year, sha256: encoded.sha256 });
    try {
        await objects.put(key, encoded.bytes, { contentType: YEAR_FILE_CONTENT_TYPE });
    } catch (error) {
        // Same key, same bytes: an earlier build of identical days (or a crash before its row).
        if (!(error instanceof ObjectExistsError)) throw error;
        const existing = await objects.head(key);
        if (existing?.size !== encoded.bytes.length) throw error;
    }
    await deps.beforeRecord?.();

    const recorded = await db.query(
        `WITH ${siteYearsSql()}
         INSERT INTO "SiteDayYearFile" (site_id, year, bucket, object_key, sha256, bytes, day_count, source_digest, built_at)
         SELECT y.site_id, y.year, $4, $5, $6, $7, $8, y.digest, $1
         FROM site_years y WHERE y.year = $9 AND y.digest = $10
         ON CONFLICT (site_id, year, bucket) DO UPDATE SET
             object_key = EXCLUDED.object_key, sha256 = EXCLUDED.sha256, bytes = EXCLUDED.bytes,
             day_count = EXCLUDED.day_count, source_digest = EXCLUDED.source_digest, built_at = EXCLUDED.built_at`,
        [now, [c.siteId], YEAR_FILE_SCHEMA, objects.bucket, key, encoded.sha256, encoded.bytes.length, days.length, c.year, c.digest],
    );
    if (!recorded.rowCount) return { status: 'changed', key };
    return { status: 'written', key, bytes: encoded.bytes.length, days: days.length };
}

/** Deletes the year's keys the committed row does not reference; counts those other than `built`. */
async function removeUnreferencedKeys(deps: BuildYearFileDeps, db: PoolClient, c: YearFileCandidate, built: string): Promise<number> {
    const { objects, prefix } = deps;
    const current = (await db.query<{ object_key: string }>(
        'SELECT object_key FROM "SiteDayYearFile" WHERE site_id = $1 AND year = $2 AND bucket = $3',
        [c.siteId, c.year, objects.bucket],
    )).rows[0]?.object_key;
    let removed = 0;
    for await (const other of objects.list(dayYearFilePrefix({ prefix, siteId: c.siteId, year: c.year }))) {
        if (other === current) continue;
        await objects.delete(other);
        if (other !== built) removed++;
    }
    return removed;
}
