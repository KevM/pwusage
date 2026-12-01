import { describe, expect, it } from 'vitest';
import { MemoryObjectStore } from '../src/lib/history-archive/memory-object-store';
import { copyDevArchiveObjects } from './copy-dev-archive-objects';

// A tiny stand-in for the Dev DB: rows reference (bucket, object) pairs.
function fakeDb(rows: { bucket: string; object: string }[], tombstones: { bucket: string; key: string }[] = [],
    yearFiles: { bucket: string; key: string }[] | null = null) {
    const query = async (sql: string, params: unknown[] = []) => {
        if (/to_regclass\('public\."SiteDayYearFile"'\)/.test(sql)) return { rows: [{ present: yearFiles !== null }] };
        if (/^\s*SELECT object_key FROM "SiteDayYearFile" WHERE bucket = \$1/.test(sql)) {
            if (yearFiles === null) throw new Error('relation "SiteDayYearFile" does not exist');
            const [bucket] = params as string[];
            return { rows: yearFiles.filter((f) => f.bucket === bucket).map((f) => ({ object_key: f.key })) };
        }
        if (/^\s*DELETE FROM "ArchiveObjectTombstone" WHERE bucket <> \$1/.test(sql)) {
            const [dev] = params as string[];
            const before = tombstones.length;
            tombstones.splice(0, tombstones.length, ...tombstones.filter((t) => t.bucket === dev));
            return { rows: [], rowCount: before - tombstones.length };
        }
        if (/^\s*UPDATE "EnergyDayArchive"/.test(sql)) {
            const [dev, prod] = params as string[];
            let n = 0;
            for (const row of rows) if (row.bucket === prod) { row.bucket = dev; n++; }
            return { rows: [], rowCount: n };
        }
        if (/^\s*SELECT DISTINCT archive_object/.test(sql)) {
            const [bucket] = params as string[];
            return { rows: [...new Set(rows.filter((r) => r.bucket === bucket).map((r) => r.object))].map((archive_object) => ({ archive_object })) };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
    };
    return { rows, tombstones, query };
}

describe('copyDevArchiveObjects', () => {
    it('copies only objects missing from the dev bucket', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        await prod.put('v1/s1/2026-01.bin', Buffer.from('january'));
        await prod.put('v1/s1/2026-02.bin', Buffer.from('february'));
        await dev.put('v1/s1/2026-01.bin', Buffer.from('january'));
        const db = fakeDb([
            { bucket: prod.bucket, object: 'v1/s1/2026-01.bin' },
            { bucket: prod.bucket, object: 'v1/s1/2026-01.bin' },
            { bucket: prod.bucket, object: 'v1/s1/2026-02.bin' },
        ]);
        const result = await copyDevArchiveObjects({ query: db.query, prod, dev });
        expect(result).toMatchObject({ copied: 1, alreadyPresent: 1 });
        expect(await dev.getRange('v1/s1/2026-02.bin', 0, 8)).toEqual(Buffer.from('february'));
    });

    it('fails without overwriting when a dev object has another size than prod', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        await prod.put('v1/s1/2026-01.bin', Buffer.from('january'));
        await dev.put('v1/s1/2026-01.bin', Buffer.from('jan'));
        const db = fakeDb([{ bucket: prod.bucket, object: 'v1/s1/2026-01.bin' }]);
        await expect(copyDevArchiveObjects({ query: db.query, prod, dev })).rejects.toThrow(/already exists with size 3, but prod has 7/);
        expect(await dev.getRange('v1/s1/2026-01.bin', 0, 3)).toEqual(Buffer.from('jan'));
        expect(db.rows.every((r) => r.bucket === prod.bucket)).toBe(true);
    });

    it('rewrites copied rows to the dev bucket', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        await prod.put('v1/s1/2026-01.bin', Buffer.from('january'));
        const db = fakeDb([
            { bucket: prod.bucket, object: 'v1/s1/2026-01.bin' },
            { bucket: prod.bucket, object: 'v1/s1/2026-01.bin' },
        ]);
        const result = await copyDevArchiveObjects({ query: db.query, prod, dev });
        expect(result.rewrittenRows).toBe(2);
        expect(db.rows.every((r) => r.bucket === dev.bucket)).toBe(true);
        expect(result.swept).toBe(0);
    });

    it('sweeps dev keys no row references, including dev/ keys', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        await prod.put('v1/s1/2026-01.bin', Buffer.from('january'));
        await dev.put('v1/gone/2025-12.bin', Buffer.from('stale'));
        await dev.put('dev/v1/s1/2026-03.bin', Buffer.from('beta wrote this'));
        const db = fakeDb([{ bucket: prod.bucket, object: 'v1/s1/2026-01.bin' }]);
        const result = await copyDevArchiveObjects({ query: db.query, prod, dev });
        expect(result.swept).toBe(2);
        const left: string[] = [];
        for await (const key of dev.list('')) left.push(key);
        expect(left).toEqual(['v1/s1/2026-01.bin']);
    });

    it('keeps dev keys that rows already reference in the dev bucket', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        await dev.put('dev/v1/s1/2026-03.bin', Buffer.from('x'));
        const db = fakeDb([{ bucket: dev.bucket, object: 'dev/v1/s1/2026-03.bin' }]);
        expect((await copyDevArchiveObjects({ query: db.query, prod, dev })).swept).toBe(0);
    });

    it('refuses identical buckets', async () => {
        const a = new MemoryObjectStore('same');
        const b = new MemoryObjectStore('same');
        const db = fakeDb([]);
        await expect(copyDevArchiveObjects({ query: db.query, prod: a, dev: b })).rejects.toThrow(/identical|same/i);
    });

    it('fails without touching rows when a prod object is missing', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        const db = fakeDb([{ bucket: prod.bucket, object: 'v1/s1/missing.bin' }]);
        await expect(copyDevArchiveObjects({ query: db.query, prod, dev })).rejects.toThrow();
        expect(db.rows[0].bucket).toBe(prod.bucket);
    });

    it('drops every tombstone outside the dev bucket, so nothing in Dev queues a prod object for deletion', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        await prod.put('v1/s1/2026-01.bin', Buffer.from('january'));
        // Copied from prod's own queue, and written by the repoint's trigger for the old bucket name.
        const db = fakeDb([{ bucket: prod.bucket, object: 'v1/s1/2026-01.bin' }], [
            { bucket: prod.bucket, key: 'v1/s1/2025.bin' },
            { bucket: prod.bucket, key: 'v1/s1/2026-01.bin' },
            { bucket: dev.bucket, key: 'dev/v1/s1/2026-03.bin' },
        ]);
        const result = await copyDevArchiveObjects({ query: db.query, prod, dev });
        expect(result.droppedTombstones).toBe(2);
        expect(db.tombstones).toEqual([{ bucket: dev.bucket, key: 'dev/v1/s1/2026-03.bin' }]);
        expect(await prod.head('v1/s1/2026-01.bin')).not.toBeNull();
    });

    it('keeps dev keys that a SiteDayYearFile row references in the dev bucket, once that table exists', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        await dev.put('dev/v1/s1/days/2025.abc.json.gz', Buffer.from('year file'));
        await dev.put('dev/v1/s1/days/2024.old.json.gz', Buffer.from('superseded'));
        const db = fakeDb([], [], [
            { bucket: dev.bucket, key: 'dev/v1/s1/days/2025.abc.json.gz' },
            // Copied from prod: names prod's bucket, so it protects nothing in dev.
            { bucket: prod.bucket, key: 'dev/v1/s1/days/2024.old.json.gz' },
        ]);
        expect((await copyDevArchiveObjects({ query: db.query, prod, dev })).swept).toBe(1);
        const left: string[] = [];
        for await (const key of dev.list('')) left.push(key);
        expect(left).toEqual(['dev/v1/s1/days/2025.abc.json.gz']);
    });
});
