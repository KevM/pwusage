import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { addDaysInSiteTimezone, parseSiteLocalDateToMidnight } from '../date-utils';
import { CompactHistoryStore } from '../prototypes/compact-history-store';
import { CompactHistoryReader } from '../prototypes/compact-history-reader';
import { MemoryObjectStore } from './memory-object-store';
import { archiveMonth, type ArchiveCandidate } from './archive-month';
import { findRollupCandidates, rollUpYear } from './rollup-year';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../db-migrations/', import.meta.url);

describe.skipIf(!socket)('roll a year up on private local PostgreSQL', { timeout: 120000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `rollup_year_test_${randomUUID().replaceAll('-', '')}`;
    const tz = 'America/Chicago';
    const fetched = new Date('2026-04-01T12:00:00Z');
    const writeNow = new Date('2026-04-20T12:00:00Z');
    const bounds = (ym: string): ArchiveCandidate => {
        const [y, m] = ym.split('-').map(Number);
        const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
        return { siteId: 'site', timezone: tz,
            monthStart: parseSiteLocalDateToMidnight(`${ym}-01`, tz), monthEnd: parseSiteLocalDateToMidnight(`${next}-01`, tz) };
    };
    const samplesFor = (day: Date, solar: number) => {
        const end = addDaysInSiteTimezone(day, 1, tz);
        return Array.from({ length: (+end - +day) / 300000 }, (_, n) => ({
            site_id: 'site', timestamp: new Date(+day + n * 300000), tariff_id: 1, tariff_schedule_id: 2,
            load_power: 20 + n % 5, solar_power: solar + n % 7, grid_power: 10, battery_power: -2, battery_soc: n % 12 === 0 ? 50 : null }));
    };
    /** Writes a few days of the month (first, middle and last) to keep the suite fast. */
    const writeMonth = async (store: CompactHistoryStore, c: ArchiveCandidate, firstDay = 0) => {
        const last = Math.round((+c.monthEnd - +c.monthStart) / 86400000) - 1;
        for (const n of [firstDay, 14, last].filter((v, i, a) => v >= firstDay && a.indexOf(v) === i)) {
            const d = addDaysInSiteTimezone(c.monthStart, n, tz);
            const r = await store.writeDay('site', d, samplesFor(d, n + 1), fetched, writeNow);
            expect(r.status).toBe('written');
        }
    };
    const tombstones = async () => (await pool.query(
        'SELECT object_key,delete_now FROM "ArchiveObjectTombstone" ORDER BY object_key')).rows;
    const months = (year: number, from = 1) => Array.from({ length: 13 - from }, (_, i) => bounds(`${year}-${String(from + i).padStart(2, '0')}`));
    const find = (now: string) => findRollupCandidates(pool, new Date(now), { limit: 10, siteIds: null });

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
            INSERT INTO "Site" VALUES ('site','America/Chicago'),('other','America/Chicago');
            INSERT INTO "Tariff" VALUES (1,'site','Utility',now());
            INSERT INTO "TariffSeason" VALUES (1,1,'All',1,1,12,31,.3,.04);
            INSERT INTO "TariffSchedule" VALUES (2,1,'Standard',.3,.04,0,6,0,24,0,0);`);
        const apply = async (name: string) => { await pool.query(readFileSync(new URL(name, migrationDir), 'utf8')); };
        for (const m of ['20260524_120000_tariff_versioning.sql', '20261007093013_compact_energy_history.sql',
            '20261007094607_compact_energy_day_metadata.sql', '20261007122207_compact_energy_scalar_reads.sql',
            '20261007132054_compact_energy_latest_projection.sql', '20261007134255_compact_energy_payload_integrity.sql',
            '20261007144600_compact_energy_trim_recovery.sql', '20261007190945_history_archive_job.sql',
            '20261024180000_history_archive_all_sites.sql', '20261024190000_day_record_v2_schema.sql',
            '20261025120000_day_record_empty_days.sql', '20261025131043_day_record_empty_status.sql',
            '20261027120000_drop_energy_data.sql', '20261027180001_drop_legacy_day_record_state.sql']) await apply(m);
        await pool.query("ALTER TABLE \"Site\" ADD COLUMN user_id text DEFAULT 'owner'");
        await pool.query(`CREATE TABLE "User" (id text PRIMARY KEY, auth_restored_at timestamptz); INSERT INTO "User" VALUES ('owner', NULL)`);
        const files = readdirSync(migrationDir);
        for (const suffix of ['_historic_effective_tariffs.sql', '_tariff_reference_periods.sql', '_urdb_estimated_rate_plans.sql',
            '_compact_day_range_verification.sql', '_history_archive_r2.sql', '_day_row_footprint.sql', '_day_checksums_bytea.sql', '_day_checksums_binary_writers.sql']) {
            const f = files.find(n => n.endsWith(suffix));
            if (!f) throw new Error(`Missing migration ${suffix}`);
            await apply(f);
        }
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "EnergyDayArchive", "ArchiveObjectTombstone" CASCADE');
    });
    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });

    it('rolls twelve month objects into one year object and tombstones them', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const all = months(2025);
        for (const c of all) await writeMonth(store, c);
        const reader = new CompactHistoryReader(store, tz);
        const yearStart = all[0].monthStart, yearEnd = all[11].monthEnd;
        const before = await reader.getRawEnergyData('site', yearStart, yearEnd);
        expect(await find('2026-01-20T12:00:00Z')).toEqual([]);
        for (const c of all) await archiveMonth({ store, objects: o, prefix: '' }, c);
        expect(await find('2026-01-14T12:00:00Z')).toEqual([]);
        expect(await find('2026-01-20T12:00:00Z')).toEqual([{ siteId: 'site', timezone: tz, year: 2025 }]);

        const result = await rollUpYear({ store, objects: o, prefix: '' }, { siteId: 'site', timezone: tz, year: 2025 });
        expect(result).toEqual({ key: 'v1/site/2025.bin', attached: 36, skipped: 0 });
        const rows = (await pool.query('SELECT DISTINCT archive_object,payload FROM "EnergyDayArchive"')).rows;
        expect(rows).toEqual([{ archive_object: 'v1/site/2025.bin', payload: null }]);
        expect(await reader.getRawEnergyData('site', yearStart, yearEnd)).toEqual(before);
        expect((await tombstones()).map(t => t.object_key)).toEqual(
            all.map((_, i) => `v1/site/2025-${String(i + 1).padStart(2, '0')}.bin`));
        expect(await find('2026-06-01T12:00:00Z')).toEqual([]);
    });

    it("rolls up a first partial year from the site's first month", async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const all = months(2025, 3);
        await writeMonth(store, all[0], 9);
        for (const c of all.slice(1)) await writeMonth(store, c);
        for (const c of all) await archiveMonth({ store, objects: o, prefix: '' }, c);
        expect(await find('2026-01-20T12:00:00Z')).toEqual([{ siteId: 'site', timezone: tz, year: 2025 }]);
        const result = await rollUpYear({ store, objects: o, prefix: '' }, { siteId: 'site', timezone: tz, year: 2025 });
        expect(result.key).toBe('v1/site/2025.bin');
        expect(result.skipped).toBe(0);
        expect((await tombstones()).length).toBe(10);
    });

    it('rolls a year up again after a month was repacked into a month object', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const all = months(2025);
        for (const c of all) { await writeMonth(store, c); await archiveMonth({ store, objects: o, prefix: '' }, c); }
        const yearArgs = { siteId: 'site', timezone: tz, year: 2025 };
        await rollUpYear({ store, objects: o, prefix: '' }, yearArgs);
        await pool.query('TRUNCATE "ArchiveObjectTombstone"');
        const reader = new CompactHistoryReader(store, tz);
        const yearStart = all[0].monthStart, yearEnd = all[11].monthEnd;
        expect(await find('2026-06-01T12:00:00Z')).toEqual([]);

        // A refetch rewrites one March day inline; the next month archive repacks all of March.
        const march = all[2];
        const d = addDaysInSiteTimezone(march.monthStart, 14, tz);
        expect((await store.writeDay('site', d, samplesFor(d, 99), new Date('2026-04-10T12:00:00Z'), writeNow)).status).toBe('written');
        await archiveMonth({ store, objects: o, prefix: '' }, march);
        const before = await reader.getRawEnergyData('site', yearStart, yearEnd);
        expect(await find('2026-06-01T12:00:00Z')).toEqual([yearArgs]);

        const result = await rollUpYear({ store, objects: o, prefix: '' }, yearArgs);
        expect(result.key).toMatch(/^v1\/site\/2025\.[0-9a-f]{8}\.bin$/);
        expect(result.skipped).toBe(0);
        const rows = (await pool.query('SELECT DISTINCT archive_object,payload FROM "EnergyDayArchive"')).rows;
        expect(rows).toEqual([{ archive_object: result.key, payload: null }]);
        const tombstoned = (await tombstones()).map(t => t.object_key);
        expect(tombstoned).toHaveLength(2);
        expect(tombstoned).toContain('v1/site/2025.bin');
        expect(tombstoned.find(k => k !== 'v1/site/2025.bin')).toMatch(/^v1\/site\/2025-03(\.[0-9a-f]{8})?\.bin$/);
        expect(await reader.getRawEnergyData('site', yearStart, yearEnd)).toEqual(before);
        expect(await find('2026-06-01T12:00:00Z')).toEqual([]);
    });

    it('is not a candidate while any day of the year still has a Postgres payload', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const all = months(2025);
        for (const c of all) await writeMonth(store, c);
        for (const c of all.slice(0, 11)) await archiveMonth({ store, objects: o, prefix: '' }, c);
        expect(await find('2026-03-01T12:00:00Z')).toEqual([]);
    });

    it('is not a candidate before January 15 of the next year (site time)', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const all = months(2025);
        for (const c of all) { await writeMonth(store, c); await archiveMonth({ store, objects: o, prefix: '' }, c); }
        // Site midnight Jan 15 2026 (Chicago, UTC-6) is 06:00Z.
        expect(await find('2026-01-15T05:59:00Z')).toEqual([]);
        expect(await find('2026-01-15T06:00:00Z')).toEqual([{ siteId: 'site', timezone: tz, year: 2025 }]);
    });
});
