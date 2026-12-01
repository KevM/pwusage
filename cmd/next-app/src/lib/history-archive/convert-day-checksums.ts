import type { Pool } from 'pg';
import { CHECKSUM_COLUMNS } from './checksum-columns';

/** A row with a hex checksum whose bytea twin is still NULL: written before the twins existed, or by the code that wrote only hex. */
export const UNCONVERTED_CHECKSUMS_SQL = `(${CHECKSUM_COLUMNS.map((c) => `(${c} IS NOT NULL AND ${c}_bin IS NULL)`).join(' OR ')})`;

/**
 * Fills the bytea twins of up to `limit` day rows in one statement and returns how many changed. Reads
 * already accept either form (`checksumHexSql`), so a row is correct before and after; the hex columns
 * are not touched. Each twin is `decode` of its hex column, which the table's constraints guarantee is 64
 * lowercase hex digits, so the bytes are exactly the ones the hex spelled.
 *
 * Idempotent and resumable. Rows another writer holds are skipped (`SKIP LOCKED`) and picked up by the
 * next call. Removed together with the hex columns once every row is converted (TODO.md).
 * Spec: docs/superpowers/specs/2026-12-01-day-row-footprint-design.md, "Checksums as bytea".
 */
export async function convertDayChecksums(pool: Pool, opts: { limit: number }): Promise<number> {
  if (!Number.isSafeInteger(opts.limit) || opts.limit < 1) throw new Error('Invalid checksum conversion limit');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    const result = await client.query(
      `WITH picked AS (
         SELECT site_id, day_start FROM "EnergyDayArchive"
         WHERE ${UNCONVERTED_CHECKSUMS_SQL}
         ORDER BY site_id, day_start LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE "EnergyDayArchive" a SET
         ${CHECKSUM_COLUMNS.map((c) => `${c}_bin = COALESCE(a.${c}_bin, decode(a.${c}, 'hex'))`).join(',\n         ')}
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
