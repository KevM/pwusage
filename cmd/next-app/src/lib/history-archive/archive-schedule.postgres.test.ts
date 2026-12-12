import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { addDaysInSiteTimezone, parseSiteLocalDateToMidnight } from '../date-utils';
import { CompactHistoryStore } from '../prototypes/compact-history-store';
import { MemoryObjectStore } from './memory-object-store';
import { archiveMonth, findArchiveCandidates, type ArchiveCandidate } from './archive-month';
import { findReauthRefetchDays } from './heal-before-archive';
import { ARCHIVE_IDLE_RECHECK_SECONDS, recordArchivePass } from './archive-schedule';
import type { ArchivePassSummary } from './run-archive-pass';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../db-migrations/', import.meta.url);

/**
 * archive_history_due() (db-migrations/*_archive_history_gate.sql) decides whether the hourly
 * pg_cron job calls the archive route. Its checks copy the pass's own candidate queries; these
 * tests keep the two in step.
 */
describe.skipIf(!socket)('archive history gate on private local PostgreSQL', { timeout: 60000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `archive_schedule_test_${randomUUID().replaceAll('-', '')}`;
    const objects = new MemoryObjectStore('test-bucket');
    const tz = 'America/Chicago';
    const fetched = new Date('2026-04-01T12:00:00Z');
    const writeNow = new Date('2026-04-20T12:00:00Z');
    const bounds = (ym: string): ArchiveCandidate => {
        const [y, m] = ym.split('-').map(Number);
        const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
        return { siteId: 'site', timezone: tz,
            monthStart: parseSiteLocalDateToMidnight(`${ym}-01`, tz), monthEnd: parseSiteLocalDateToMidnight(`${next}-01`, tz) };
    };
    const samplesFor = (day: Date) => {
        const end = addDaysInSiteTimezone(day, 1, tz);
        return Array.from({ length: (+end - +day) / 300000 }, (_, n) => ({
            site_id: 'site', timestamp: new Date(+day + n * 300000), tariff_id: 1, tariff_schedule_id: 2,
            load_power: 20 + n % 5, solar_power: 3 + n % 7, grid_power: 10, battery_power: -2, battery_soc: n % 12 === 0 ? 50 : null }));
    };
    const store = () => new CompactHistoryStore(pool, 15000, undefined, objects);
    const writeDays = async (c: ArchiveCandidate, skip: number[] = []) => {
        for (let n = 0, d = c.monthStart; d < c.monthEnd; d = addDaysInSiteTimezone(c.monthStart, ++n, tz)) {
            if (!skip.includes(n)) await store().writeDay('site', d, samplesFor(d), fetched, writeNow);
        }
    };
    const due = async (at: Date) => (await pool.query<{ due: boolean }>('SELECT public.archive_history_due($1) AS due', [at])).rows[0].due;
    const idleSchedule = () => pool.query(`UPDATE "ArchiveHistorySchedule" SET next_run_at = 'infinity'`);
    const summary = (over: Partial<ArchivePassSummary> = {}): ArchivePassSummary => ({
        swept: 0, rowsCompacted: 0, reauthRefetched: 0, monthsArchived: 0, yearsRolledUp: 0, yearFilesBuilt: 0,
        failed: 0, skipped: 0, stopped: 'done', ...over,
    });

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
            INSERT INTO "Site" VALUES ('site','America/Chicago');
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
        await pool.query(`ALTER TABLE "Site" ADD COLUMN user_id text DEFAULT 'owner',
            ADD COLUMN tesla_connection_user_id text, ADD COLUMN connection_restored_at timestamptz`);
        await pool.query(`CREATE TABLE "User" (id text PRIMARY KEY, auth_restored_at timestamptz); INSERT INTO "User" VALUES ('owner', NULL)`);
        const files = readdirSync(migrationDir);
        for (const suffix of ['_historic_effective_tariffs.sql', '_tariff_reference_periods.sql', '_urdb_estimated_rate_plans.sql',
            '_compact_day_range_verification.sql', '_history_archive_r2.sql', '_day_row_footprint.sql', '_day_checksums_bytea.sql',
            '_day_checksums_binary_writers.sql', '_archive_history_gate.sql']) {
            const f = files.find(n => n.endsWith(suffix));
            if (!f) throw new Error(`Missing migration ${suffix}`);
            await apply(f);
        }
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "EnergyDayArchive", "ArchiveObjectTombstone", "ArchiveHealAttempt" CASCADE');
        await pool.query('UPDATE "User" SET auth_restored_at = NULL');
        await idleSchedule();
    });
    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });

    const jan = bounds('2026-01');

    it('is due when the schedule row is missing, and idle with a future run and no work', async () => {
        await pool.query('DELETE FROM "ArchiveHistorySchedule"');
        expect(await due(new Date())).toBe(true);
        await pool.query(`INSERT INTO "ArchiveHistorySchedule" (id, next_run_at) VALUES (1, 'infinity')`);
        expect(await due(new Date())).toBe(false);
    });

    it('runs the next slot after a pass with work and a day later after an idle pass', async () => {
        const hour = 3600_000;
        await recordArchivePass(pool, summary({ monthsArchived: 1 }));
        expect(await due(new Date(Date.now() + hour))).toBe(true);
        await recordArchivePass(pool, summary({ stopped: 'budget' }));
        expect(await due(new Date(Date.now() + hour))).toBe(true);
        await recordArchivePass(pool, summary());
        expect(await due(new Date(Date.now() + hour))).toBe(false);
        expect(await due(new Date(Date.now() + ARCHIVE_IDLE_RECHECK_SECONDS * 1000 + 60_000))).toBe(true);
    });

    it('sees a settled month exactly when findArchiveCandidates does', async () => {
        await writeDays(jan);
        // January settles 14 days after it ends: Feb 15, site midnight.
        for (const at of [new Date('2026-02-14T12:00:00Z'), new Date('2026-02-15T05:30:00Z'), new Date('2026-02-15T06:30:00Z')]) {
            const candidates = await findArchiveCandidates(pool, at, { limit: 20, siteIds: null });
            expect(await due(at), at.toISOString()).toBe(candidates.length > 0);
        }
        expect(await due(new Date('2026-02-15T06:30:00Z'))).toBe(true);
        await archiveMonth({ store: store(), objects, prefix: '' }, jan);
        expect(await due(new Date('2026-04-20T12:00:00Z'))).toBe(false);
    });

    it('sees a re-authorized refetch exactly when findReauthRefetchDays does', async () => {
        await writeDays(jan, [9]);
        await archiveMonth({ store: store(), objects, prefix: '' }, jan);
        await pool.query('TRUNCATE "ArchiveObjectTombstone"');
        const gave = new Date('2026-02-20T12:00:00Z');
        await pool.query(`INSERT INTO "ArchiveHealAttempt" (site_id, day_start, reason, attempted_at) VALUES ('site', $1, 'no_token', $2)`,
            [addDaysInSiteTimezone(jan.monthStart, 9, tz), gave]);
        const at = new Date('2026-04-20T12:00:00Z');
        const check = async () => {
            const days = await findReauthRefetchDays(pool, { limit: 50, siteIds: null });
            expect(await due(at)).toBe(days.length > 0);
        };
        await check();
        expect(await due(at)).toBe(false);
        await pool.query('UPDATE "User" SET auth_restored_at = $1', [new Date('2026-03-01T00:00:00Z')]);
        await check();
        expect(await due(at)).toBe(true);
    });

    it('is due when a tombstone can be swept', async () => {
        const at = new Date('2026-04-20T12:00:00Z');
        await pool.query(`INSERT INTO "ArchiveObjectTombstone" (bucket, object_key, unreferenced_at, delete_now)
            VALUES ('test-bucket', 'a', $1, false)`, [new Date('2026-04-01T00:00:00Z')]);
        expect(await due(at)).toBe(false);
        expect(await due(new Date('2026-07-01T00:00:00Z'))).toBe(true);
        await pool.query(`INSERT INTO "ArchiveObjectTombstone" (bucket, object_key, unreferenced_at, delete_now)
            VALUES ('test-bucket', 'b', $1, true)`, [at]);
        expect(await due(at)).toBe(true);
    });
});
