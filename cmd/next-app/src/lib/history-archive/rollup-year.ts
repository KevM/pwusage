import type { Pool } from 'pg';
import { parseSiteLocalDateToMidnight } from '../date-utils';
import { DAY_GAP_HEAL_DAYS } from '../prototypes/day-attribution';
import type { CompactHistoryStore } from '../prototypes/compact-history-store';
import { packArchiveObject, yearKey } from './archive-object';
import { putVerifyAttach } from './archive-month';
import { checksumHexSql } from './checksum-columns';
import type { ArchiveObjectStore } from './object-store';

export interface RollupCandidate {
  siteId: string;
  timezone: string;
  year: number;
}

const DAY_MS = 86_400_000;

// Last path segment of a year key (`YYYY.bin` / `YYYY.<rev>.bin`); see yearKey in archive-object.ts.
const YEAR_KEY_RE = '(^|/)[0-9]{4}(\\.[0-9a-f]{8})?\\.bin$';

/**
 * Site-local years that ended on or before the site midnight DAY_GAP_HEAL_DAYS ago, whose non-empty
 * days are all archived (a pointer, no Postgres payload) and not yet consolidated: at least one day
 * points at a month object, or the days span more than one year object (a refetch repack can leave
 * a mix). A year held by exactly one year object is not a candidate. Oldest first.
 * A site's first year may start mid-year. One query, no payload bytes read.
 */
export async function findRollupCandidates(
  pool: Pool,
  now: Date,
  opts: { limit: number; siteIds: string[] | null },
): Promise<RollupCandidate[]> {
  const { rows } = await pool.query<{ site_id: string; timezone: string; year: number }>(
    `WITH years AS (
       SELECT a.site_id, s.timezone,
              date_trunc('year', a.day_start AT TIME ZONE s.timezone) AS local_year,
              count(*) FILTER (WHERE a.payload IS NULL AND a.archive_object IS NOT NULL AND a.archive_object !~ $5) AS not_in_year,
              count(DISTINCT a.archive_object) FILTER (WHERE a.payload IS NULL AND a.archive_object ~ $5) AS year_objects,
              count(*) FILTER (WHERE a.payload IS NOT NULL OR a.archive_object IS NULL) AS inline
       FROM "EnergyDayArchive" a JOIN "Site" s ON s.id = a.site_id
       WHERE a.status IS DISTINCT FROM 'empty' AND ${checksumHexSql('payload_checksum', 'a.')} IS NOT NULL
         AND ($2::text[] IS NULL OR a.site_id = ANY($2::text[]))
       GROUP BY a.site_id, s.timezone, local_year
     )
     SELECT site_id, timezone, extract(year FROM local_year)::int AS year FROM years
     WHERE inline = 0 AND (not_in_year > 0 OR year_objects > 1)
       AND (local_year + interval '1 year') AT TIME ZONE timezone
           <= date_trunc('day', ($1::timestamptz - make_interval(secs => $3::double precision)) AT TIME ZONE timezone) AT TIME ZONE timezone
     ORDER BY local_year, site_id
     LIMIT $4`,
    [now, opts.siteIds, DAY_GAP_HEAL_DAYS * DAY_MS / 1000, opts.limit, YEAR_KEY_RE],
  );
  return rows.map(r => ({ siteId: r.site_id, timezone: r.timezone, year: r.year }));
}

export interface RollUpYearDeps {
  store: CompactHistoryStore;
  objects: ArchiveObjectStore;
  prefix: string;
  /** Test hook: runs after the object is written and verified, before pointers are attached. */
  beforeAttach?: () => Promise<void>;
}

/**
 * Rebuilds a year's month objects as one year object (the resolver coalesces to one ranged GET per
 * month object), verifies it, then re-points the days; the trigger tombstones the month objects once
 * unreferenced. Returns an empty key when the year has no non-empty days.
 */
export async function rollUpYear(
  deps: RollUpYearDeps,
  c: RollupCandidate,
): Promise<{ key: string; attached: number; skipped: number }> {
  const start = parseSiteLocalDateToMidnight(`${c.year}-01-01`, c.timezone);
  const end = parseSiteLocalDateToMidnight(`${c.year + 1}-01-01`, c.timezone);
  const days = await deps.store.readMonthForArchive(c.siteId, start, end);
  if (!days.length) return { key: '', attached: 0, skipped: 0 };

  const keyBase = { prefix: deps.prefix, siteId: c.siteId, year: c.year };
  return putVerifyAttach(deps, c.siteId, days, packArchiveObject(days), yearKey(keyBase), rev => yearKey({ ...keyBase, rev }));
}
