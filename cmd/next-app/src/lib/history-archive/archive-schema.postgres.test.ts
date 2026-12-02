import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../db-migrations/', import.meta.url);
const dayMs = 86400000;

describe.skipIf(!socket)('history archive R2 schema on private local PostgreSQL', { timeout: 30000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `archive_schema_test_${randomUUID().replaceAll('-', '')}`;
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
        await apply('_day_row_footprint.sql');
        // A row the code before the bytea checksums wrote, and the table's file, before the expand migration runs.
        legacyDay = await insertDay(pool, { payload: Buffer.from('x') });
        fileBefore = (await pool.query(`SELECT relfilenode::text AS f FROM pg_class WHERE oid='"EnergyDayArchive"'::regclass`)).rows[0].f;
        await apply('_day_checksums_bytea.sql');
        // Read now: the first beforeEach truncates the table.
        fileAfter = (await pool.query(`SELECT relfilenode::text AS f FROM pg_class WHERE oid='"EnergyDayArchive"'::regclass`)).rows[0].f;
        legacyRow = (await pool.query(`SELECT checksum_bin, payload_checksum_bin, metadata_checksum_bin, latest_checksum_bin, checksum
            FROM "EnergyDayArchive" WHERE day_start=$1`, [legacyDay])).rows[0];
    });
    let legacyDay: Date;
    let fileBefore: string;
    let fileAfter: string;
    let legacyRow: Record<string, unknown>;
    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });
    it('migration applies twice', async () => {
        await apply('_history_archive_r2.sql');
        await apply('_history_archive_r2.sql');
    });
    it('day row footprint migration applies twice, after the archive migration is reapplied', async () => {
        await apply('_day_row_footprint.sql');
        await apply('_day_row_footprint.sql');
    });
    it('day checksums bytea migration applies twice', async () => {
        await apply('_day_checksums_bytea.sql');
        await apply('_day_checksums_bytea.sql');
    });
    it('adds the bytea checksum columns without rewriting the table or touching a row', async () => {
        const columns = (await pool.query(`SELECT column_name, data_type, is_nullable FROM information_schema.columns
            WHERE table_name='EnergyDayArchive' AND column_name LIKE '%checksum_bin' ORDER BY column_name`)).rows;
        expect(columns).toEqual(['checksum_bin', 'latest_checksum_bin', 'metadata_checksum_bin', 'payload_checksum_bin']
            .map(column_name => ({ column_name, data_type: 'bytea', is_nullable: 'YES' })));
        expect(fileAfter).toBe(fileBefore);
        expect(legacyRow).toEqual({ checksum_bin: null, payload_checksum_bin: null, metadata_checksum_bin: null, latest_checksum_bin: null, checksum: 'a'.repeat(64) });
    });
    it('keeps the hex checksum columns as text, which the code running during the deploy reads and writes', async () => {
        const hexColumns = (await pool.query(`SELECT column_name, data_type FROM information_schema.columns
            WHERE table_name='EnergyDayArchive' AND column_name IN ('checksum','payload_checksum','metadata_checksum','latest_checksum') ORDER BY column_name`)).rows;
        expect(hexColumns).toEqual(['checksum', 'latest_checksum', 'metadata_checksum', 'payload_checksum'].map(column_name => ({ column_name, data_type: 'text' })));
    });
    it('bridges old hex writes, new binary writes, and the last legacy rows', async () => {
        const oldDay = await insertDay(pool, { payload: Buffer.from('x') });
        try {
            await apply('_day_checksums_binary_writers.sql');
            await apply('_day_checksums_binary_writers.sql');
            const nextDay = new Date(+oldDay + dayMs * 100);
            await pool.query(`INSERT INTO "EnergyDayArchive" (site_id,day_start,day_end,revision,format_version,codec,axis,
                checksum_bin,payload,sample_count,expected_slots,attribution_complete,metadata_version,status,fetched_at,
                payload_checksum_bin,attribution,metadata_checksum_bin,first_timestamp,last_timestamp,max_interior_gap_ms)
                SELECT site_id,$2,$3,$4,format_version,codec,axis,
                    checksum_bin,payload,sample_count,expected_slots,attribution_complete,metadata_version,status,fetched_at,
                    payload_checksum_bin,attribution,metadata_checksum_bin,$2,$2,max_interior_gap_ms
                FROM "EnergyDayArchive" WHERE day_start=$1`, [oldDay,nextDay,new Date(+nextDay + dayMs),randomUUID()]);
            await insertDay(pool, { payload: Buffer.from('x') });
            const rows = (await pool.query(`SELECT checksum, encode(checksum_bin, 'hex') AS binary
                FROM "EnergyDayArchive" ORDER BY day_start`)).rows;
            expect(rows).toEqual(Array.from({ length: 3 }, () => ({ checksum: 'a'.repeat(64), binary: 'a'.repeat(64) })));
        } finally {
            await pool.query('DROP TRIGGER IF EXISTS day_checksum_hex_bridge ON "EnergyDayArchive"');
        }
    });
    it('holds a day timeline inline or shared, never both and never neither', async () => {
        const day = await insertDay(pool, { payload: Buffer.from('x') });
        const id = (await pool.query(`SELECT public.intern_day_attribution(attribution)::text AS id FROM "EnergyDayArchive" WHERE day_start=$1`, [day])).rows[0].id;
        await expect(pool.query(`UPDATE "EnergyDayArchive" SET attribution_id=$2::bigint WHERE day_start=$1`, [day, id]))
            .rejects.toThrow('EnergyDayArchive_attribution_check');
        await expect(pool.query(`UPDATE "EnergyDayArchive" SET attribution=NULL WHERE day_start=$1`, [day]))
            .rejects.toThrow('EnergyDayArchive_attribution_check');
        await pool.query(`UPDATE "EnergyDayArchive" SET attribution=NULL,attribution_id=$2::bigint WHERE day_start=$1`, [day, id]);
        expect((await pool.query(`SELECT public.day_attribution_of(attribution,attribution_id) AS a FROM "EnergyDayArchive" WHERE day_start=$1`, [day])).rows[0].a)
            .toEqual({ timelineRevision: 'r', segments: [] });
        await expect(pool.query(`UPDATE "EnergyDayArchive" SET attribution_id=42 WHERE day_start=$1`, [day]))
            .rejects.toThrow('EnergyDayArchive_attribution_id_fkey');
    });
    it('keeps the shared timeline table and its functions to service access', async () => {
        const table = (await pool.query(`SELECT relrowsecurity, has_table_privilege('anon','"DayAttribution"','SELECT') AS anon,
            has_table_privilege('authenticated','"DayAttribution"','SELECT') AS authenticated FROM pg_class WHERE oid='"DayAttribution"'::regclass`)).rows[0];
        expect(table).toEqual({ relrowsecurity: true, anon: false, authenticated: false });
        for (const fn of ['public.intern_day_attribution(jsonb)', 'public.day_attribution_of(jsonb,bigint)', 'public.day_attribution_id(jsonb)']) {
            const grants = (await pool.query(`SELECT has_function_privilege('anon',$1,'EXECUTE') AS anon,
                has_function_privilege('authenticated',$1,'EXECUTE') AS authenticated,has_function_privilege('service_role',$1,'EXECUTE') AS service`, [fn])).rows[0];
            expect(grants).toEqual({ anon: false, authenticated: false, service: true });
        }
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "EnergyDayArchive", "ArchiveObjectTombstone", "DayAttribution" CASCADE');
    });

    let n = 0;
    type Row = { payload?: Buffer | null; pointer?: [string, string, number, number] | null; payloadChecksum?: string | null; day?: number };
    const insertDay = async (db: { query: Pool['query'] }, row: Row) => {
        const day = new Date(Date.UTC(2026, 0, 1) + (row.day ?? n++) * dayMs);
        const pointer = row.pointer === undefined ? null : row.pointer;
        await db.query(`INSERT INTO "EnergyDayArchive"
            (site_id,day_start,day_end,revision,format_version,codec,axis,checksum,payload,sample_count,expected_slots,
             attribution_complete,metadata_version,status,fetched_at,payload_checksum,attribution,metadata_checksum,first_timestamp,last_timestamp,max_interior_gap_ms,
             archive_bucket,archive_object,archive_offset,archive_length)
            VALUES ('site',$1,$2,$3,2,'gzip','grid',$4,$5,288,288,true,3,'complete',now(),$6,'{"timelineRevision":"r","segments":[]}'::jsonb,$11,$1,$1,0,$7,$8,$9,$10)`,
        [day, new Date(+day + dayMs), randomUUID(), 'a'.repeat(64), row.payload === undefined ? null : row.payload,
            row.payloadChecksum === undefined ? 'b'.repeat(64) : row.payloadChecksum,
            pointer?.[0] ?? null, pointer?.[1] ?? null, pointer?.[2] ?? null, pointer?.[3] ?? null, 'c'.repeat(64)]);
        return day;
    };
    const tombstones = async () => (await pool.query(
        'SELECT bucket,object_key,delete_now FROM "ArchiveObjectTombstone" ORDER BY bucket,object_key')).rows;

    it('rejects a non-empty day with no payload and no pointer', async () => {
        await expect(insertDay(pool, {})).rejects.toThrow(/EnergyDayArchive_empty_record_check/);
    });
    it('accepts a non-empty day with a pointer and null payload', async () => {
        await insertDay(pool, { pointer: ['b', 'k', 0, 10] });
        expect((await pool.query('SELECT 1 FROM "EnergyDayArchive"')).rowCount).toBe(1);
    });
    it('rejects a pointer without a payload checksum', async () => {
        await expect(insertDay(pool, { pointer: ['b', 'k', 0, 10], payloadChecksum: null }))
            .rejects.toThrow(/EnergyDayArchive_empty_record_check/);
    });
    it('rejects a partial pointer', async () => {
        await expect(insertDay(pool, { payload: Buffer.from('x'), pointer: ['b', 'k', null as unknown as number, 10] }))
            .rejects.toThrow(/EnergyDayArchive_archive_pointer_check/);
    });
    it('tombstones an object when its last row is deleted', async () => {
        const d1 = await insertDay(pool, { pointer: ['b', 'k', 0, 10] });
        const d2 = await insertDay(pool, { pointer: ['b', 'k', 10, 10] });
        await pool.query('DELETE FROM "EnergyDayArchive" WHERE day_start=$1', [d1]);
        expect(await tombstones()).toEqual([]);
        await pool.query('DELETE FROM "EnergyDayArchive" WHERE day_start=$1', [d2]);
        expect(await tombstones()).toEqual([{ bucket: 'b', object_key: 'k', delete_now: false }]);
    });
    it('re-pointing tombstones the old object', async () => {
        const d = await insertDay(pool, { pointer: ['b', 'old', 0, 10] });
        await pool.query(`UPDATE "EnergyDayArchive" SET archive_object='new' WHERE day_start=$1`, [d]);
        expect(await tombstones()).toEqual([{ bucket: 'b', object_key: 'old', delete_now: false }]);
    });
    it('re-referencing an object clears its tombstone', async () => {
        const d = await insertDay(pool, { pointer: ['b', 'k', 0, 10] });
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query('DELETE FROM "EnergyDayArchive" WHERE day_start=$1', [d]);
            await insertDay(client, { pointer: ['b', 'k', 0, 10] });
            await client.query('COMMIT');
        } finally { client.release(); }
        expect(await tombstones()).toEqual([]);
    });
    const deleteWithFlag = async (day: Date) => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`SET LOCAL pwusage.archive_delete_now='on'`);
            await client.query('DELETE FROM "EnergyDayArchive" WHERE day_start=$1', [day]);
            await client.query('COMMIT');
        } finally { client.release(); }
    };
    it('marks delete_now when the session flag is on', async () => {
        const d = await insertDay(pool, { pointer: ['b', 'k', 0, 10] });
        await deleteWithFlag(d);
        expect(await tombstones()).toEqual([{ bucket: 'b', object_key: 'k', delete_now: true }]);
    });
    it('ORs delete_now into an existing tombstone and restarts its unreferenced_at', async () => {
        const d = await insertDay(pool, { pointer: ['b', 'k', 0, 10] });
        await pool.query(`INSERT INTO "ArchiveObjectTombstone"(bucket,object_key,unreferenced_at)
            VALUES ('b','k', now() - interval '1 hour')`);
        await deleteWithFlag(d);
        const rows = (await pool.query(
            `SELECT delete_now, unreferenced_at < now() - interval '30 minutes' AS old FROM "ArchiveObjectTombstone"`)).rows;
        expect(rows).toEqual([{ delete_now: true, old: false }]);
    });
    it('writes one tombstone when two rows on one object are deleted in one statement', async () => {
        await insertDay(pool, { pointer: ['b', 'k', 0, 10] });
        await insertDay(pool, { pointer: ['b', 'k', 10, 10] });
        await pool.query('DELETE FROM "EnergyDayArchive"');
        expect(await tombstones()).toEqual([{ bucket: 'b', object_key: 'k', delete_now: false }]);
    });
    it('writes one tombstone when two rows are re-pointed away from one object in one statement', async () => {
        await insertDay(pool, { pointer: ['b', 'old', 0, 10] });
        await insertDay(pool, { pointer: ['b', 'old', 10, 10] });
        await pool.query(`UPDATE "EnergyDayArchive" SET archive_object='new'`);
        expect(await tombstones()).toEqual([{ bucket: 'b', object_key: 'old', delete_now: false }]);
    });
    it('keeps the old object when only some rows are re-pointed', async () => {
        const d = await insertDay(pool, { pointer: ['b', 'old', 0, 10] });
        await insertDay(pool, { pointer: ['b', 'old', 10, 10] });
        await pool.query(`UPDATE "EnergyDayArchive" SET archive_object='new' WHERE day_start=$1`, [d]);
        expect(await tombstones()).toEqual([]);
    });
});
