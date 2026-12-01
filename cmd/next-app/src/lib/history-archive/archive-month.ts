import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { formatSiteDate } from '../date-utils';
import { withIoDeadline } from '../io-deadline';
import { DAY_GAP_HEAL_DAYS } from '../prototypes/day-attribution';
import { ArchiveBusyError, type CompactHistoryStore, type MonthArchiveDay } from '../prototypes/compact-history-store';
import { checksumHexSql } from './checksum-columns';
import { monthKey, newRevisionSuffix, packArchiveObject, type PackedEntry } from './archive-object';
import { ObjectExistsError, type ArchiveObjectStore } from './object-store';

export { ArchiveBusyError };

export interface ArchiveCandidate {
  siteId: string;
  timezone: string;
  monthStart: Date;
  monthEnd: Date;
}

const DAY_MS = 86_400_000;

/**
 * Site-local months that still hold an inline payload and ended on or before the site midnight
 * DAY_GAP_HEAL_DAYS ago (past the gap-heal window, so no refetch rewrites them), oldest first.
 * One query: the cron runs it every tick, so it reads no payload bytes.
 */
export async function findArchiveCandidates(
  pool: Pool,
  now: Date,
  opts: { limit: number; siteIds: string[] | null },
): Promise<ArchiveCandidate[]> {
  const { rows } = await pool.query<{ site_id: string; timezone: string; month_start: Date; month_end: Date }>(
    `WITH months AS (
       SELECT a.site_id, s.timezone,
              date_trunc('month', a.day_start AT TIME ZONE s.timezone) AS local_month
       FROM "EnergyDayArchive" a JOIN "Site" s ON s.id = a.site_id
       WHERE a.payload IS NOT NULL AND ${checksumHexSql('payload_checksum', 'a.')} IS NOT NULL AND a.status IS DISTINCT FROM 'empty'
         AND ($2::text[] IS NULL OR a.site_id = ANY($2::text[]))
       GROUP BY a.site_id, s.timezone, local_month
     ), bounded AS (
       SELECT site_id, timezone,
              local_month AT TIME ZONE timezone AS month_start,
              (local_month + interval '1 month') AT TIME ZONE timezone AS month_end,
              date_trunc('day', ($1::timestamptz - make_interval(secs => $3::double precision)) AT TIME ZONE timezone) AT TIME ZONE timezone AS cutoff
       FROM months
     )
     SELECT site_id, timezone, month_start, month_end FROM bounded
     WHERE month_end <= cutoff
     ORDER BY month_start, site_id
     LIMIT $4`,
    [now, opts.siteIds, DAY_GAP_HEAL_DAYS * DAY_MS / 1000, opts.limit],
  );
  return rows.map(r => ({
    siteId: r.site_id,
    timezone: r.timezone,
    monthStart: new Date(r.month_start),
    monthEnd: new Date(r.month_end),
  }));
}

export interface ArchiveMonthDeps {
  store: CompactHistoryStore;
  objects: ArchiveObjectStore;
  prefix: string;
  /** Test hook: runs after the object is written and verified, before pointers are attached. */
  beforeAttach?: () => Promise<void>;
}

/**
 * Packs every non-empty day of the month into one object, verifies it, then moves the days'
 * payloads out of Postgres. A failure after the put leaves Postgres untouched and tombstones the
 * new object. Returns an empty key when the month has nothing to archive.
 */
export async function archiveMonth(
  deps: ArchiveMonthDeps,
  c: ArchiveCandidate,
): Promise<{ key: string; attached: number; skipped: number }> {
  const { store, prefix } = deps;
  const days = await store.readMonthForArchive(c.siteId, c.monthStart, c.monthEnd);
  if (!days.length) return { key: '', attached: 0, skipped: 0 };

  const [year, month] = formatSiteDate(c.monthStart, c.timezone).split('-').map(Number);
  const keyBase = { prefix, siteId: c.siteId, year, month };
  const plainKey = monthKey(keyBase);
  const packed = packArchiveObject(days);

  return putVerifyAttach(deps, c.siteId, days, packed, plainKey, rev => monthKey({ ...keyBase, rev }));
}

/**
 * Shared by the month archive and the year roll-up: conditional put (retried once under a revision
 * key when an orphan holds the plain key), verify size and one sampled range, then attach pointers.
 * A failure after the put tombstones the new object and rethrows, leaving the rows untouched.
 */
export async function putVerifyAttach(
  deps: ArchiveMonthDeps,
  siteId: string,
  days: MonthArchiveDay[],
  packed: { body: Buffer; entries: PackedEntry[] },
  plainKey: string,
  revisionKey: (rev: string) => string,
): Promise<{ key: string; attached: number; skipped: number }> {
  const { store, objects } = deps;
  const { body, entries } = packed;
  let key = days.some(d => d.pointer?.object === plainKey && d.pointer.bucket === objects.bucket)
    ? revisionKey(newRevisionSuffix())
    : plainKey;
  try {
    await objects.put(key, body);
  } catch (error) {
    // An orphan from an earlier failed run holds the plain key; leave it for the sweep.
    if (!(error instanceof ObjectExistsError) || key !== plainKey) throw error;
    key = revisionKey(newRevisionSuffix());
    await objects.put(key, body);
  }

  let result: { attached: number; skipped: number };
  try {
    const head = await objects.head(key);
    if (!head || head.size !== body.length) {
      throw new Error(`Archive verification failed for ${key}: size ${head?.size ?? 'missing'} != ${body.length}`);
    }
    const probe = entries[Math.floor(entries.length / 2)];
    const sample = await objects.getRange(key, probe.offset, probe.length);
    if (createHash('sha256').update(sample).digest('hex') !== probe.checksum) {
      throw new Error(`Archive verification failed for ${key}: checksum mismatch at ${probe.offset}`);
    }
    await deps.beforeAttach?.();
    result = await store.attachArchivePointers(
      siteId,
      days.map((d, i) => ({
        dayStart: d.dayStart,
        revision: d.revision,
        pointer: { bucket: objects.bucket, object: key, offset: entries[i].offset, length: entries[i].length },
      })),
    );
  } catch (error) {
    // The caller's deadline may be what aborted us; cleanup runs in its own bounded scope so the
    // tombstone is still persisted.
    await withIoDeadline(CLEANUP_DEADLINE_MS, () => discardObject(deps, siteId, key), null).catch(() => undefined);
    throw error;
  }
  // Every day changed under us (or the site was deleted): nothing references the object.
  if (result.attached === 0) await discardObject(deps, siteId, key);
  return { key, ...result };
}

const CLEANUP_DEADLINE_MS = 2_000;

/**
 * Tombstones an object nothing references. If its site was deleted meanwhile, the account
 * deletion's purge may already have run, so delete the object now instead of in 90 days; the
 * `delete_now` tombstone stays as the retry if this delete fails.
 */
async function discardObject(deps: ArchiveMonthDeps, siteId: string, key: string): Promise<void> {
  if (await deps.store.tombstoneObject(deps.objects.bucket, key, siteId)) {
    await deps.objects.delete(key);
  }
}
