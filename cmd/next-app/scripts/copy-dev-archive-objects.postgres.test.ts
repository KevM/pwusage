import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryObjectStore } from '../src/lib/history-archive/memory-object-store';
import { copyDevArchiveObjects } from './copy-dev-archive-objects';

/** The copy step's SQL against the real SiteDayYearFile migration (run by test-dev-copy-scripts.sh). */
const socket = process.env.DEV_COPY_TEST_SOCKET;
const PORT = 55442;
const migrationDir = new URL('../db-migrations/', import.meta.url);

describe.skipIf(!socket)('copy settled-year day files into the dev bucket on private local PostgreSQL', () => {
    let admin: Pool;
    let pool: Pool;
    const database = `copy_dev_year_files_${randomUUID().replaceAll('-', '')}`;

    beforeAll(async () => {
        admin = new Pool({ host: socket, port: PORT, user: process.env.USER, database: 'postgres', max: 2 });
        await admin.query(`CREATE DATABASE ${database}`);
        pool = new Pool({ host: socket, port: PORT, user: process.env.USER, database, max: 2 });
        await pool.query(`DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            END $$;
            CREATE TABLE "Site" (id text PRIMARY KEY);
            CREATE TABLE "EnergyDayArchive" (archive_bucket text, archive_object text);
            CREATE TABLE "ArchiveObjectTombstone" (bucket text, object_key text);
            INSERT INTO "Site" VALUES ('s1');`);
        const file = readdirSync(migrationDir).find(n => n.endsWith('_day_year_files.sql'));
        if (!file) throw new Error('Missing day_year_files migration');
        await pool.query(readFileSync(new URL(file, migrationDir), 'utf8'));
    });

    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });

    it('copies, repoints, drops dangling rows and keeps the copies through the sweep, twice over', async () => {
        const prod = new MemoryObjectStore('pwusage-history-prod');
        const dev = new MemoryObjectStore('pwusage-history-dev');
        const key = 'v1/s1/days/2025.0123456789abcdef.json.gz';
        await prod.put(key, Buffer.from('gzip bytes'));
        const sha = 'a'.repeat(64);
        await pool.query(`INSERT INTO "SiteDayYearFile" (site_id, year, bucket, object_key, sha256, bytes, day_count, source_digest)
            VALUES ('s1', 2025, $1, $2, $3, 10, 365, 'd25'), ('s1', 2024, $1, 'v1/s1/days/2024.bbbbbbbbbbbbbbbb.json.gz', $3, 10, 366, 'd24'),
                   ('s1', 2025, $4, 'dev/v1/s1/days/2025.ffffffffffffffff.json.gz', $3, 10, 365, 'old')`,
        [prod.bucket, key, sha, dev.bucket]);
        const query = (sql: string, params?: unknown[]) => pool.query(sql, params);

        const first = await copyDevArchiveObjects({ query, prod, dev });
        expect(first).toMatchObject({ yearFilesCopied: 1, yearFileRowsRewritten: 1, yearFileRowsDropped: 1, swept: 0 });
        const rows = (await pool.query('SELECT year, bucket, object_key, source_digest FROM "SiteDayYearFile" ORDER BY year')).rows;
        expect(rows).toEqual([{ year: 2025, bucket: dev.bucket, object_key: `dev/${key}`, source_digest: 'd25' }]);
        expect(dev.bytes(`dev/${key}`)).toEqual(Buffer.from('gzip bytes'));

        const second = await copyDevArchiveObjects({ query, prod, dev });
        expect(second).toMatchObject({ yearFilesCopied: 0, yearFileRowsRewritten: 0, swept: 0 });
        expect(dev.bytes(`dev/${key}`)).toBeDefined();
        expect(prod.bytes(key)).toEqual(Buffer.from('gzip bytes'));
    });
});
