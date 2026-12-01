import { createHash } from 'node:crypto';
import { checksumHexSql } from './checksum-columns';
import { ArchiveReadError, type ArchiveObjectStore } from './object-store';

/** Ranges in one object closer than this are fetched as a single GET. */
const MAX_COALESCE_GAP_BYTES = 4096;

/** The pointer columns of a day row; the payload checksum comes back as hex whichever form holds it. */
export const POINTER_COLUMNS_SQL = `${checksumHexSql('payload_checksum')} AS payload_checksum,archive_bucket,archive_object,archive_offset,archive_length`;

export interface PointerColumns {
  payload: Buffer | null;
  payload_checksum: string | null;
  archive_bucket: string | null;
  archive_object: string | null;
  archive_offset: number | null;
  archive_length: number | null;
}

/** Request counts a caller can collect for its logs; `HistoryReadStats` has these fields. */
export interface ResolveCounters {
  /** Ranged GETs sent (one per coalesced range). */
  r2Requests: number;
  /** Bytes those GETs asked for. */
  r2Bytes: number;
}

interface Pending {
  index: number;
  offset: number;
  length: number;
  checksum: string | null;
}

interface Group {
  offset: number;
  end: number;
  members: Pending[];
}

function coalesce(ranges: Pending[]): Group[] {
  const sorted = [...ranges].sort((a, b) => a.offset - b.offset);
  const groups: Group[] = [];
  for (const r of sorted) {
    const last = groups[groups.length - 1];
    if (last && r.offset - last.end <= MAX_COALESCE_GAP_BYTES) {
      last.end = Math.max(last.end, r.offset + r.length);
      last.members.push(r);
    } else {
      groups.push({ offset: r.offset, end: r.offset + r.length, members: [r] });
    }
  }
  return groups;
}

/**
 * Fills `payload` for rows whose day record lives in the object store. Rows with a
 * payload pass through untouched; the input rows are never mutated. Call after the
 * read transaction commits so no pooled connection is held across object-store I/O.
 */
export async function resolveArchivedPayloads<T extends PointerColumns>(
  rows: T[],
  store: ArchiveObjectStore | null,
  counters?: ResolveCounters,
): Promise<T[]> {
  const byObject = new Map<string, Pending[]>();
  rows.forEach((row, index) => {
    if (row.payload || row.archive_object === null) return;
    if (
      row.archive_bucket === null ||
      row.archive_offset === null ||
      row.archive_length === null
    ) {
      throw new ArchiveReadError('Archived day record has an incomplete pointer');
    }
    if (!store) throw new ArchiveReadError('Day record is archived but no object store is configured');
    if (row.archive_bucket !== store.bucket) {
      throw new ArchiveReadError(
        `Day record is in bucket ${row.archive_bucket}, not the configured ${store.bucket}`,
      );
    }
    const list = byObject.get(row.archive_object) ?? [];
    list.push({
      index,
      offset: Number(row.archive_offset),
      length: Number(row.archive_length),
      checksum: row.payload_checksum,
    });
    byObject.set(row.archive_object, list);
  });
  if (byObject.size === 0) return rows;

  if (!store) throw new ArchiveReadError('Day record is archived but no object store is configured');
  const source = store;
  const out = [...rows];
  const fetches: Promise<void>[] = [];
  for (const [key, ranges] of byObject) {
    for (const group of coalesce(ranges)) {
      if (counters) {
        counters.r2Requests++;
        counters.r2Bytes += group.end - group.offset;
      }
      fetches.push(
        (async () => {
          const bytes = await source.getRange(key, group.offset, group.end - group.offset);
          if (bytes.length !== group.end - group.offset) {
            throw new ArchiveReadError(`Short read from ${key}`);
          }
          for (const m of group.members) {
            const slice = Buffer.from(bytes.subarray(m.offset - group.offset, m.offset - group.offset + m.length));
            const digest = createHash('sha256').update(slice).digest('hex');
            if (digest !== m.checksum) {
              throw new ArchiveReadError(`Payload checksum mismatch for ${key} at ${m.offset}`);
            }
            out[m.index] = { ...rows[m.index], payload: slice };
          }
        })(),
      );
    }
  }
  await Promise.all(fetches);
  return out;
}
