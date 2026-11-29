import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { MemoryObjectStore } from './memory-object-store';
import { sweepTombstones } from './sweep-tombstones';
import { readFileSync, readdirSync, statSync } from 'node:fs';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../db-migrations/', import.meta.url);
const dayMs = 86400000;

describe.skipIf(!socket)('tombstone sweep on private local PostgreSQL', { timeout: 60000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `sweep_tombstones_test_${randomUUID().replaceAll('-', '')}`;
    const apply = async (suffix: string) => {
        const file = readdirSync(migrationDir).find(name => name.endsWith(suffix));
        if (!file) throw new Error(`Missing migration ${suffix}`);
        await pool.query(readFileSync(new URL(file, migrationDir), 'utf8'));
    };
    beforeAll(async () => {
        if (!socket || !/^\/(?:private\/)?tmp\/compact-energy-pg-[A-Za-z0-9-]+$/.test(socket)
            || (statSync(socket).mode & 0o777) !== 0o700) throw new Error('Unsafe integration socket');
        admin = new Pool({ host: socket, port: 55439, database: 'postgres', user: process.env.USER });
        await admin.query(`CREATE DATABASE ${database}`);
        pool = new Pool({ host: socket, port: 55439, database, user: process.env.USER, max: 5 });
        await pool.query(`DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            END $$;
            CREATE TABLE "Site" (id text PRIMARY KEY, timezone text NOT NULL);
            CREATE TABLE "Tariff" (id int PRIMARY KEY, site_id text, name text, updated timestamptz, is_current boolean NOT NULL DEFAULT true);
            CREATE TABLE "TariffSeason" (id int PRIMARY KEY, tariff_id int, name text, from_month int, from_day int,
                to_month int, to_day int, buy_rate float8, sell_rate float8);
            CREATE TABLE "TariffSchedule" (id int PRIMARY KEY, season_id int, name text, buy_rate float8, sell_rate float8,
                from_day_of_week int, to_day_of_week int, from_hour int, to_hour int, from_minute int, to_minute int);
            CREATE TABLE "LoadTag" (end_time timestamptz);
            CREATE TABLE "EnergyData" (site_id text, timestamp timestamptz, tariff_id int, tariff_schedule_id int,
                load_power float8, solar_power float8, grid_power float8, battery_power float8, battery_soc float8,
                PRIMARY KEY (site_id,timestamp));
            INSERT INTO "Site" VALUES ('site','America/Chicago');`);
        for (const migration of ['20260524_120000_tariff_versioning.sql', '20261007093013_compact_energy_history.sql',
            '20261007094607_compact_energy_day_metadata.sql', '20261007122207_compact_energy_scalar_reads.sql',
            '20261007132054_compact_energy_latest_projection.sql', '20261007134255_compact_energy_payload_integrity.sql',
            '20261007144600_compact_energy_trim_recovery.sql', '20261007190945_history_archive_job.sql',
            '20261024180000_history_archive_all_sites.sql', '20261024190000_day_record_v2_schema.sql',
            '20261025120000_day_record_empty_days.sql', '20261025131043_day_record_empty_status.sql',
            '20261027120000_drop_energy_data.sql', '20261027180001_drop_legacy_day_record_state.sql']) {
            await apply(migration);
        }
        await apply('_history_archive_r2.sql');
    });
    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "EnergyDayArchive", "ArchiveObjectTombstone" CASCADE');
    });

    const now = new Date('2026-06-01T00:00:00Z');
    const ago = (days: number) => new Date(+now - days * dayMs);
    const bucket = 'test-bucket';
    let n = 0;
    const insertDay = async (b: string, key: string, siteId = 'site') => {
        const day = new Date(Date.UTC(2026, 0, 1) + n++ * dayMs);
        await pool.query(`INSERT INTO "EnergyDayArchive"
            (site_id,day_start,day_end,revision,format_version,codec,axis,checksum,payload,sample_count,expected_slots,
             attribution_complete,metadata_version,status,fetched_at,payload_checksum,attribution,metadata_checksum,first_timestamp,last_timestamp,max_interior_gap_ms,
             archive_bucket,archive_object,archive_offset,archive_length)
            VALUES ($9,$1,$2,$3,2,'gzip','grid',$4,NULL,288,288,true,3,'complete',now(),$5,'{"timelineRevision":"r","segments":[]}'::jsonb,$6,$1,$1,0,$7,$8,0,10)`,
        [day, new Date(+day + dayMs), randomUUID(), 'a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64), b, key, siteId]);
    };
    const tombstone = (b: string, key: string, at: Date, deleteNow = false) => pool.query(
        'INSERT INTO "ArchiveObjectTombstone" (bucket,object_key,unreferenced_at,delete_now) VALUES ($1,$2,$3,$4)', [b, key, at, deleteNow]);
    const remaining = async () => (await pool.query(
        'SELECT bucket,object_key FROM "ArchiveObjectTombstone" ORDER BY bucket,object_key')).rows.map(r => `${r.bucket}/${r.object_key}`);
    const storeWith = async (...keys: string[]) => {
        const o = new MemoryObjectStore(bucket);
        for (const k of keys) await o.put(k, Buffer.from('x'));
        return o;
    };

    it('deletes delete_now tombstones immediately', async () => {
        const o = await storeWith('k');
        await tombstone(bucket, 'k', now, true);
        await expect(sweepTombstones({ pool, objects: o }, { now, onlyDeleteNow: true, limit: 10 }))
            .resolves.toEqual({ deleted: 1, skipped: 0 });
        expect(await o.head('k')).toBeNull();
        expect(await remaining()).toEqual([]);
    });

    it('waits 90 days for ordinary tombstones', async () => {
        const o = await storeWith('young', 'old');
        await tombstone(bucket, 'young', ago(89));
        await tombstone(bucket, 'old', ago(91));
        await expect(sweepTombstones({ pool, objects: o }, { now, limit: 10 })).resolves.toEqual({ deleted: 1, skipped: 0 });
        expect(await o.head('young')).not.toBeNull();
        expect(await o.head('old')).toBeNull();
        expect(await remaining()).toEqual([`${bucket}/young`]);
    });

    it('onlyDeleteNow leaves aged ordinary tombstones alone', async () => {
        const o = await storeWith('old');
        await tombstone(bucket, 'old', ago(400));
        await expect(sweepTombstones({ pool, objects: o }, { now, onlyDeleteNow: true, limit: 10 }))
            .resolves.toEqual({ deleted: 0, skipped: 0 });
        expect(await o.head('old')).not.toBeNull();
    });

    it('skips and clears a tombstone whose object is referenced again', async () => {
        const o = await storeWith('k');
        await insertDay(bucket, 'k');
        // A failure path tombstoned an object that ended up referenced; the trigger would have
        // cleared it, so recreate that state directly.
        await tombstone(bucket, 'k', ago(200), true);
        await expect(sweepTombstones({ pool, objects: o }, { now, limit: 10 })).resolves.toEqual({ deleted: 0, skipped: 1 });
        expect(await o.head('k')).not.toBeNull();
        expect(await remaining()).toEqual([]);
    });

    it("never deletes another bucket's tombstones", async () => {
        const o = await storeWith('k');
        await tombstone('other-bucket', 'k', ago(400), true);
        await expect(sweepTombstones({ pool, objects: o }, { now, limit: 10 })).resolves.toEqual({ deleted: 0, skipped: 0 });
        expect(await o.head('k')).not.toBeNull();
        expect(await remaining()).toEqual(['other-bucket/k']);
    });

    it('keeps the tombstone when the object delete fails', async () => {
        const o = await storeWith('k');
        await tombstone(bucket, 'k', now, true);
        o.failNext('delete', new Error('r2 down'));
        await expect(sweepTombstones({ pool, objects: o }, { now, limit: 10 })).rejects.toThrow('r2 down');
        expect(await remaining()).toEqual([`${bucket}/k`]);
    });

    it('honours the limit', async () => {
        const o = await storeWith('a', 'b', 'c');
        for (const k of ['a', 'b', 'c']) await tombstone(bucket, k, now, true);
        await expect(sweepTombstones({ pool, objects: o }, { now, limit: 2 })).resolves.toEqual({ deleted: 2, skipped: 0 });
        expect(await remaining()).toHaveLength(1);
    });

    it('account deletion marks the site\'s objects delete_now and removes them after commit', async () => {
        const o = await storeWith('v1/gone/2026-01.bin', 'v1/kept/2026-01.bin');
        await pool.query(`INSERT INTO "Site" VALUES ('gone','UTC'),('kept','UTC')`);
        await insertDay(bucket, 'v1/gone/2026-01.bin', 'gone');
        await insertDay(bucket, 'v1/gone/2026-01.bin', 'gone');
        await insertDay(bucket, 'v1/kept/2026-01.bin', 'kept');
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query("SELECT set_config('pwusage.archive_delete_now', 'on', true)");
            await client.query(`DELETE FROM "EnergyDayArchive" WHERE site_id = ANY($1::text[])`, [['gone']]);
            await client.query('COMMIT');
        } finally { client.release(); }
        expect((await pool.query('SELECT delete_now FROM "ArchiveObjectTombstone"')).rows).toEqual([{ delete_now: true }]);
        await expect(sweepTombstones({ pool, objects: o }, { now: new Date(), onlyDeleteNow: true, limit: 10 }))
            .resolves.toEqual({ deleted: 1, skipped: 0 });
        expect(await o.head('v1/gone/2026-01.bin')).toBeNull();
        expect(await o.head('v1/kept/2026-01.bin')).not.toBeNull();
    });

    it('a plain delete outside the account-deletion setting is not delete_now', async () => {
        await insertDay(bucket, 'plain');
        await pool.query('DELETE FROM "EnergyDayArchive"');
        expect((await pool.query('SELECT delete_now FROM "ArchiveObjectTombstone"')).rows).toEqual([{ delete_now: false }]);
    });
});
