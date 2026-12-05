import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { addDaysInSiteTimezone, parseSiteLocalDateToMidnight } from '../date-utils';
import { CompactHistoryStore } from '../prototypes/compact-history-store';
import { MemoryObjectStore } from './memory-object-store';
import type { ArchiveCandidate } from './archive-month';
import type { TeslaClient } from '../tesla-client';
import type { EnsureDataResult } from '../importer';
import type { DateWindow } from '../importer/import-planner';
import { findReauthRefetchDays, healMonthBeforeArchive, refetchReauthDays, type HealDeps } from './heal-before-archive';
import { TeslaConnectionRequiredError } from '../tesla-refresh-outcome';
import { TeslaRateLimitError } from '../tesla-client';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../db-migrations/', import.meta.url);

describe.skipIf(!socket)('heal before archiving on private local PostgreSQL', { timeout: 60000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `heal_before_archive_test_${randomUUID().replaceAll('-', '')}`;
    const objects = () => new MemoryObjectStore('test-bucket');
    const tz = 'America/Chicago';
    const fetched = new Date('2026-04-01T12:00:00Z');
    const writeNow = new Date('2026-04-20T12:00:00Z');
    const bounds = (ym: string, zone = tz): ArchiveCandidate => {
        const [y, m] = ym.split('-').map(Number);
        const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
        return { siteId: 'site', timezone: zone,
            monthStart: parseSiteLocalDateToMidnight(`${ym}-01`, zone), monthEnd: parseSiteLocalDateToMidnight(`${next}-01`, zone) };
    };
    const samplesFor = (day: Date, solar: number, zone = tz) => {
        const end = addDaysInSiteTimezone(day, 1, zone);
        return Array.from({ length: (+end - +day) / 300000 }, (_, n) => ({
            site_id: 'site', timestamp: new Date(+day + n * 300000), tariff_id: 1, tariff_schedule_id: 2,
            load_power: 20 + n % 5, solar_power: solar + n % 7, grid_power: 10, battery_power: -2, battery_soc: n % 12 === 0 ? 50 : null }));
    };
    const dayAt = (c: ArchiveCandidate, n: number) => addDaysInSiteTimezone(c.monthStart, n, c.timezone);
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
        await pool.query('ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS history_backfill_from timestamptz');
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "EnergyDayArchive", "ArchiveObjectTombstone", "ArchiveHealAttempt" CASCADE');
        await pool.query('UPDATE "User" SET auth_restored_at = NULL');
        await pool.query('UPDATE "Site" SET history_backfill_from = NULL');
    });
    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });

    const now = new Date('2026-04-20T12:00:00Z');
    const jan = bounds('2026-01');
    const store = () => new CompactHistoryStore(pool, 15000, undefined, objects());
    const client = {} as TeslaClient;
    const result = (over: Partial<EnsureDataResult> = {}): EnsureDataResult =>
        ({ complete: true, rows: [], processedWindows: 0, totalWindows: 0, changedDays: [], ...over });
    /** Fake importer: `fill` lists day offsets it writes as full days. */
    const makeDeps = (opts: { token?: boolean; fill?: number[]; complete?: boolean; processed?: number; answered?: (days: DateWindow[]) => DateWindow[]; budgetHit?: boolean } = {}) => {
        const calls: DateWindow[][] = [];
        const deps: HealDeps = {
            pool,
            createClient: async () => (opts.token === false ? null : client),
            refetch: async (_c, _s, days) => {
                calls.push(days);
                for (const n of opts.fill ?? []) {
                    const d = dayAt(jan, n);
                    if (days.some(w => +w.start === +d)) await store().writeDay('site', d, samplesFor(d, 1), fetched, writeNow);
                }
                const answeredWindows = opts.answered ? opts.answered(days) : days.slice(0, opts.processed ?? days.length);
                return result({ complete: opts.complete ?? true, processedWindows: answeredWindows.length, totalWindows: days.length, answeredWindows,
                    timeBudgetExceeded: opts.budgetHit ?? false });
            },
        };
        return { deps, calls };
    };
    const heal = (deps: HealDeps) => healMonthBeforeArchive(deps, jan, { now, maxTimeMs: 1000 });
    const attempts = async () => (await pool.query(
        `SELECT to_char(day_start AT TIME ZONE 'America/Chicago','YYYY-MM-DD') AS day, reason FROM "ArchiveHealAttempt" ORDER BY day_start`)).rows;
    const dayName = (w: DateWindow) => w.start.toISOString();
    /** Writes days 5..30 (so days 0..4 are before the site's first day) except the offsets in `skip`. */
    const seed = async (skip: number[] = [], from = 5) => {
        const s = store();
        for (let n = from; n < 31; n++) {
            if (skip.includes(n)) continue;
            const d = dayAt(jan, n);
            await s.writeDay('site', d, samplesFor(d, 1), fetched, writeNow);
        }
    };

    it('records no_token for every gap when the site has no client', async () => {
        await seed([10, 11]);
        const { deps, calls } = makeDeps({ token: false });
        expect(await heal(deps)).toBe('ready');
        expect(calls).toEqual([]);
        expect(await attempts()).toEqual([{ day: '2026-01-11', reason: 'no_token' }, { day: '2026-01-12', reason: 'no_token' }]);
    });

    it('limits targets to days from the site first stored day', async () => {
        await seed([10]);
        const { deps, calls } = makeDeps({ fill: [10] });
        expect(await heal(deps)).toBe('ready');
        expect(calls[0].map(dayName)).toEqual([dayAt(jan, 10).toISOString()]);
    });

    it('does not target days before history_backfill_from', async () => {
        await seed([10, 12]);
        await pool.query('UPDATE "Site" SET history_backfill_from = $1 WHERE id = \'site\'', [dayAt(jan, 11)]);
        const { deps, calls } = makeDeps({ fill: [12] });
        await heal(deps);
        expect(calls[0].map(dayName)).toEqual([dayAt(jan, 12).toISOString()]);
    });

    it('refetches gaps and records tesla_missing for what Tesla could not fill', async () => {
        await seed([10, 11]);
        const { deps, calls } = makeDeps({ fill: [10] });
        expect(await heal(deps)).toBe('ready');
        expect(calls[0].map(dayName)).toEqual([dayAt(jan, 10).toISOString(), dayAt(jan, 11).toISOString()]);
        expect(calls[0][0].end).toEqual(dayAt(jan, 11));
        expect(await attempts()).toEqual([{ day: '2026-01-12', reason: 'tesla_missing' }]);
    });

    it('targets open and gapped days but not complete or empty ones', async () => {
        await seed([10]);
        await pool.query(`UPDATE "EnergyDayArchive" SET status='open' WHERE day_start=$1`, [dayAt(jan, 12)]);
        await pool.query(`UPDATE "EnergyDayArchive" SET status='gapped' WHERE day_start=$1`, [dayAt(jan, 13)]);
        await pool.query('DELETE FROM "EnergyDayArchive" WHERE day_start=$1', [dayAt(jan, 14)]);
        await store().writeDay('site', dayAt(jan, 14), [], fetched, writeNow);
        const { deps, calls } = makeDeps();
        await heal(deps);
        const status = (await pool.query('SELECT status FROM "EnergyDayArchive" WHERE day_start=$1', [dayAt(jan, 14)])).rows[0].status;
        expect(status).toBe('empty');
        expect(calls[0].map(dayName)).toEqual([10, 12, 13].map(n => dayAt(jan, n).toISOString()));
    });

    it('returns budget and records nothing for unreached days', async () => {
        await seed([10, 11, 12]);
        const { deps } = makeDeps({ complete: false, processed: 1, budgetHit: true });
        expect(await heal(deps)).toBe('budget');
        expect(await attempts()).toEqual([{ day: '2026-01-11', reason: 'tesla_missing' }]);
    });

    it('returns retry, not budget, when the import lock is busy', async () => {
        await seed([10, 11]);
        // Importer.withSiteSync reports a held lock as an incomplete 0/0 result.
        const deps: HealDeps = { ...makeDeps().deps, refetch: async () => result({ complete: false, answeredWindows: [] }) };
        expect(await heal(deps)).toBe('retry');
        expect(await attempts()).toEqual([]);
    });

    it('records no_token when the stored connection needs reconnecting', async () => {
        await seed([10, 11]);
        const deps: HealDeps = { ...makeDeps().deps, refetch: async () => { throw new TeslaConnectionRequiredError(); } };
        expect(await heal(deps)).toBe('ready');
        expect(await attempts()).toEqual([
            { day: '2026-01-11', reason: 'no_token' },
            { day: '2026-01-12', reason: 'no_token' },
        ]);
    });

    it('returns rate-limited and records nothing when Tesla throttles the refetch', async () => {
        await seed([10, 11]);
        const deps: HealDeps = { ...makeDeps().deps, refetch: async () => { throw new TeslaRateLimitError(new Date('2026-04-20T12:00:23Z'), 'header'); } };
        expect(await heal(deps)).toBe('rate-limited');
        expect(await attempts()).toEqual([]);
    });

    it('rethrows other refetch failures and records nothing', async () => {
        await seed([10]);
        const deps: HealDeps = { ...makeDeps().deps, refetch: async () => { throw new Error('network down'); } };
        await expect(heal(deps)).rejects.toThrow('network down');
        expect(await attempts()).toEqual([]);
    });

    it('leaves a failed request retryable when a later day is answered', async () => {
        await seed([10, 11, 12]);
        // The first target's request fails, the second is answered with nothing, the third is never reached.
        const { deps } = makeDeps({ complete: false, answered: days => [days[1]] });
        expect(await heal(deps)).toBe('retry');
        expect(await attempts()).toEqual([{ day: '2026-01-12', reason: 'tesla_missing' }]);
    });

    it('skips days already attempted', async () => {
        await seed([10, 11]);
        await pool.query(`INSERT INTO "ArchiveHealAttempt" VALUES ('site',$1,'tesla_missing',$2)`, [dayAt(jan, 10), now]);
        const { deps, calls } = makeDeps();
        await heal(deps);
        expect(calls[0].map(dayName)).toEqual([dayAt(jan, 11).toISOString()]);
        const none = makeDeps();
        await heal(none.deps);
        expect(none.calls).toEqual([]);
    });

    it('retries no_token days after a re-auth', async () => {
        await seed([10]);
        await pool.query(`INSERT INTO "ArchiveHealAttempt" VALUES ('site',$1,'no_token',$2)`, [dayAt(jan, 10), new Date('2026-04-01T00:00:00Z')]);
        const before = makeDeps({ fill: [10] });
        await heal(before.deps);
        expect(before.calls).toEqual([]);
        await pool.query(`UPDATE "User" SET auth_restored_at = $1`, [new Date('2026-04-10T00:00:00Z')]);
        const after = makeDeps({ fill: [10] });
        expect(await heal(after.deps)).toBe('ready');
        expect(after.calls[0].map(dayName)).toEqual([dayAt(jan, 10).toISOString()]);
    });

    it('findReauthRefetchDays ignores tesla_missing and non-archived months', async () => {
        await seed([10, 11], 0);
        const o = objects();
        const s = new CompactHistoryStore(pool, 15000, undefined, o);
        const { archiveMonth } = await import('./archive-month');
        await archiveMonth({ store: s, objects: o, prefix: '' }, jan);
        const old = new Date('2026-04-01T00:00:00Z');
        await pool.query(`INSERT INTO "ArchiveHealAttempt" VALUES ('site',$1,'no_token',$3),('site',$2,'tesla_missing',$3)`,
            [dayAt(jan, 10), dayAt(jan, 11), old]);
        // A no_token day in a month with nothing archived.
        const feb = bounds('2026-02');
        await pool.query(`INSERT INTO "ArchiveHealAttempt" VALUES ('site',$1,'no_token',$2)`, [dayAt(feb, 3), old]);
        const find = () => findReauthRefetchDays(pool, { limit: 10, siteIds: null });
        expect(await find()).toEqual([]);
        await pool.query(`UPDATE "User" SET auth_restored_at = $1`, [new Date('2026-04-10T00:00:00Z')]);
        expect(await find()).toEqual([{ siteId: 'site', days: [{ start: dayAt(jan, 10), end: dayAt(jan, 11) }] }]);
        expect(await findReauthRefetchDays(pool, { limit: 10, siteIds: ['other'] })).toEqual([]);
        const refetched = makeDeps();
        expect(await refetchReauthDays(refetched.deps, 'site', [{ start: dayAt(jan, 10), end: dayAt(jan, 11) }], { now, maxTimeMs: 1000 })).toBe('ready');
        expect(await find()).toEqual([]);
    });
});
