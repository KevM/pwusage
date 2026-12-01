import { describe, expect, it } from 'vitest';
import { MemoryObjectStore } from '../src/lib/history-archive/memory-object-store';
import { copyDevArchiveObjects } from './copy-dev-archive-objects';

// A tiny stand-in for the Dev DB: rows reference (bucket, object) pairs.
type YearFileRow = { bucket: string; key: string; site?: string; year?: number };
function fakeDb(rows: { bucket: string; object: string }[], tombstones: { bucket: string; key: string }[] = [],
    yearFiles: YearFileRow[] | null = null) {
    const query = async (sql: string, params: unknown[] = []) => {
        if (/^\s*SELECT site_id, year, object_key FROM "SiteDayYearFile" WHERE bucket = \$1/.test(sql)) {
            const [bucket] = params as string[];
            return { rows: (yearFiles ?? []).filter((f) => f.bucket === bucket)
                .map((f) => ({ site_id: f.site, year: f.year, object_key: f.key })) };
        }
        if (/^\s*DELETE FROM "SiteDayYearFile" WHERE site_id = \$1 AND year = \$2 AND bucket = \$3/.test(sql)) {
            const [site, year, bucket] = params as [string, number, string];
            const list = yearFiles ?? [];
            const before = list.length;
            list.splice(0, list.length, ...list.filter((f) => !(f.site === site && f.year === year && f.bucket === bucket)));
            return { rows: [], rowCount: before - list.length };
        }
        if (/^\s*UPDATE "SiteDayYearFile" SET bucket = \$1, object_key = \$2/.test(sql)) {
            const [dev, key, site, year, prod] = params as [string, string, string, number, string];
            let n = 0;
            for (const f of yearFiles ?? []) if (f.site === site && f.year === year && f.bucket === prod) { f.bucket = dev; f.key = key; n++; }
            return { rows: [], rowCount: n };
        }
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
    return { rows, tombstones, yearFiles, query };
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

    describe('settled-year day files', () => {
        const prodKey = 'v1/s1/days/2025.0123456789abcdef.json.gz';
        const devKey = `dev/${prodKey}`;
        const setup = async () => {
            const prod = new MemoryObjectStore('pwusage-history-prod');
            const dev = new MemoryObjectStore('pwusage-history-dev');
            await prod.put(prodKey, Buffer.from('gzip bytes'), { contentType: 'application/gzip' });
            return { prod, dev };
        };

        it("copies each prod year file under Dev's key prefix and repoints its row", async () => {
            const { prod, dev } = await setup();
            const db = fakeDb([], [], [{ bucket: prod.bucket, key: prodKey, site: 's1', year: 2025 }]);
            const result = await copyDevArchiveObjects({ query: db.query, prod, dev });
            expect(result).toMatchObject({ yearFilesCopied: 1, yearFilesAlreadyPresent: 0, yearFileRowsRewritten: 1,
                yearFileRowsDropped: 0, swept: 0 });
            expect(dev.bytes(devKey)).toEqual(Buffer.from('gzip bytes'));
            expect(dev.contentType(devKey)).toBe('application/gzip');
            expect(db.yearFiles).toEqual([{ bucket: dev.bucket, key: devKey, site: 's1', year: 2025 }]);
            // Prod is only read.
            expect(prod.bytes(prodKey)).toEqual(Buffer.from('gzip bytes'));
        });

        it('is idempotent: a second run copies nothing and keeps the file', async () => {
            const { prod, dev } = await setup();
            const db = fakeDb([], [], [{ bucket: prod.bucket, key: prodKey, site: 's1', year: 2025 }]);
            await copyDevArchiveObjects({ query: db.query, prod, dev });
            const again = await copyDevArchiveObjects({ query: db.query, prod, dev });
            expect(again).toMatchObject({ yearFilesCopied: 0, yearFileRowsRewritten: 0, swept: 0 });
            expect(dev.bytes(devKey)).toBeDefined();
        });

        it('skips an object already in the dev bucket and replaces a stale dev row for the same year', async () => {
            const { prod, dev } = await setup();
            await dev.put(devKey, Buffer.from('gzip bytes'));
            const db = fakeDb([], [], [
                { bucket: prod.bucket, key: prodKey, site: 's1', year: 2025 },
                { bucket: dev.bucket, key: 'dev/v1/s1/days/2025.ffffffffffffffff.json.gz', site: 's1', year: 2025 },
            ]);
            const result = await copyDevArchiveObjects({ query: db.query, prod, dev });
            expect(result).toMatchObject({ yearFilesCopied: 0, yearFilesAlreadyPresent: 1, yearFileRowsRewritten: 1 });
            expect(db.yearFiles).toEqual([{ bucket: dev.bucket, key: devKey, site: 's1', year: 2025 }]);
        });

        it('drops a copied row whose object is missing from prod instead of leaving it dangling', async () => {
            const { prod, dev } = await setup();
            const db = fakeDb([], [], [
                { bucket: prod.bucket, key: prodKey, site: 's1', year: 2025 },
                { bucket: prod.bucket, key: 'v1/s1/days/2024.aaaaaaaaaaaaaaaa.json.gz', site: 's1', year: 2024 },
            ]);
            const result = await copyDevArchiveObjects({ query: db.query, prod, dev });
            expect(result).toMatchObject({ yearFilesCopied: 1, yearFileRowsRewritten: 1, yearFileRowsDropped: 1 });
            expect(db.yearFiles?.map((f) => f.year)).toEqual([2025]);
        });

        it('refuses to overwrite a dev object of another size', async () => {
            const { prod, dev } = await setup();
            await dev.put(devKey, Buffer.from('x'));
            const db = fakeDb([], [], [{ bucket: prod.bucket, key: prodKey, site: 's1', year: 2025 }]);
            await expect(copyDevArchiveObjects({ query: db.query, prod, dev })).rejects.toThrow(/refusing to overwrite/);
            expect(db.yearFiles?.[0].bucket).toBe(prod.bucket);
        });
    });
});
