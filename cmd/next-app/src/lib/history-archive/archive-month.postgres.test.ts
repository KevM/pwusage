import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { checkIoDeadline, IoDeadlineError, withIoDeadline } from '../io-deadline';
import { addDaysInSiteTimezone, parseSiteLocalDateToMidnight } from '../date-utils';
import { CompactHistoryStore } from '../prototypes/compact-history-store';
import { CompactHistoryReader } from '../prototypes/compact-history-reader';
import { MemoryObjectStore } from './memory-object-store';
import { ArchiveBusyError, archiveMonth, findArchiveCandidates, type ArchiveCandidate } from './archive-month';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../db-migrations/', import.meta.url);

describe.skipIf(!socket)('archive a month on private local PostgreSQL', { timeout: 60000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `archive_month_test_${randomUUID().replaceAll('-', '')}`;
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
    const writeMonth = async (store: CompactHistoryStore, c: ArchiveCandidate) => {
        for (let d = dayAt(c, 0), n = 0; d < c.monthEnd; d = dayAt(c, ++n)) {
            const r = await store.writeDay('site', d, samplesFor(d, n + 1, c.timezone), fetched, writeNow);
            expect(r.status).toBe('written');
        }
    };
    const tombstones = async () => (await pool.query(
        'SELECT bucket,object_key,delete_now FROM "ArchiveObjectTombstone" ORDER BY object_key')).rows;
    const payloadless = async () => (await pool.query(
        'SELECT count(*)::int AS n FROM "EnergyDayArchive" WHERE payload IS NULL')).rows[0].n;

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

    it('archives a settled month and nulls its payloads', async () => {
        const o = objects();
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const jan = bounds('2026-01');
        await writeMonth(store, jan);
        const reader = new CompactHistoryReader(store, tz);
        const before = await reader.getRawEnergyData('site', jan.monthStart, jan.monthEnd);
        const result = await archiveMonth({ store, objects: o, prefix: '' }, jan);
        expect(result).toEqual({ key: 'v1/site/2026-01.bin', attached: 31, skipped: 0 });
        const rows = (await pool.query(
            'SELECT payload,archive_bucket,archive_object FROM "EnergyDayArchive"')).rows;
        expect(rows).toHaveLength(31);
        for (const r of rows) {
            expect(r).toEqual({ payload: null, archive_bucket: 'test-bucket', archive_object: 'v1/site/2026-01.bin' });
        }
        expect(await reader.getRawEnergyData('site', jan.monthStart, jan.monthEnd)).toEqual(before);
        expect(await tombstones()).toEqual([]);
        await expect(findArchiveCandidates(pool, new Date('2026-04-20T12:00:00Z'), { limit: 10, siteIds: null }))
            .resolves.toEqual([]);
    });

    it('skips months inside the 14-day window', async () => {
        const store = new CompactHistoryStore(pool, 15000, undefined, objects());
        const jan = bounds('2026-01');
        for (const n of [0, 30]) {
            const d = dayAt(jan, n);
            await store.writeDay('site', d, samplesFor(d, 1), fetched, writeNow);
        }
        const find = (now: string, siteIds: string[] | null = null) =>
            findArchiveCandidates(pool, new Date(now), { limit: 10, siteIds });
        expect(await find('2026-02-13T12:00:00Z')).toEqual([]);
        expect(await find('2026-02-15T12:00:00Z')).toEqual([jan]);
        expect(await find('2026-02-15T12:00:00Z', ['other'])).toEqual([]);
        expect(await find('2026-02-15T12:00:00Z', ['site'])).toEqual([jan]);
    });

    it('lists oldest months first and honours the limit', async () => {
        const store = new CompactHistoryStore(pool, 15000, undefined, objects());
        const feb = bounds('2026-02'), jan = bounds('2026-01');
        for (const c of [feb, jan]) await store.writeDay('site', dayAt(c, 3), samplesFor(dayAt(c, 3), 1), fetched, writeNow);
        const found = await findArchiveCandidates(pool, new Date('2026-04-01T12:00:00Z'), { limit: 1, siteIds: null });
        expect(found).toEqual([jan]);
    });

    it('packs a DST month by site-local days', async () => {
        const o = objects();
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const mar = bounds('2026-03');
        await writeMonth(store, mar);
        const result = await archiveMonth({ store, objects: o, prefix: '' }, mar);
        expect(result.attached).toBe(31);
        const { parseFooter, parseIndex, FOOTER_BYTES } = await import('./archive-object');
        const size = (await o.head(result.key))!.size;
        const footer = parseFooter(await o.getRange(result.key, size - FOOTER_BYTES, FOOTER_BYTES));
        const index = parseIndex(await o.getRange(result.key, footer.indexOffset, footer.indexLength));
        expect(index).toHaveLength(31);
        const dstDay = parseSiteLocalDateToMidnight('2026-03-08', tz);
        const row = (await pool.query('SELECT day_start,day_end FROM "EnergyDayArchive" WHERE day_start=$1', [dstDay])).rows[0];
        expect(+row.day_end - +row.day_start).toBe(23 * 3600000);
        expect(index.map(e => +e.dayStart)).toContain(+dstDay);
    });

    it('skips rows whose revision changed after packing', async () => {
        const o = objects();
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const jan = bounds('2026-01');
        await writeMonth(store, jan);
        const changed = dayAt(jan, 5);
        const result = await archiveMonth({ store, objects: o, prefix: '', beforeAttach: async () => {
            const r = await store.writeDay('site', changed, samplesFor(changed, 99), new Date(+fetched + 1000), writeNow);
            expect(r.status).toBe('written');
        } }, jan);
        expect(result).toMatchObject({ attached: 30, skipped: 1 });
        const row = (await pool.query('SELECT payload FROM "EnergyDayArchive" WHERE day_start=$1', [changed])).rows[0];
        expect(row.payload).not.toBeNull();
        expect(await payloadless()).toBe(30);
    });

    it('repacks a partly archived month under a revision key and tombstones the old object', async () => {
        const o = objects();
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const jan = bounds('2026-01');
        await writeMonth(store, jan);
        await archiveMonth({ store, objects: o, prefix: '' }, jan);
        const d = dayAt(jan, 10);
        await store.writeDay('site', d, samplesFor(d, 50), new Date(+fetched + 1000), writeNow);
        const reader = new CompactHistoryReader(store, tz);
        const before = await reader.getRawEnergyData('site', jan.monthStart, jan.monthEnd);
        const result = await archiveMonth({ store, objects: o, prefix: '' }, jan);
        expect(result.key).toMatch(/^v1\/site\/2026-01\.[0-9a-f]{8}\.bin$/);
        expect(result).toMatchObject({ attached: 31, skipped: 0 });
        expect(await tombstones()).toEqual([{ bucket: 'test-bucket', object_key: 'v1/site/2026-01.bin', delete_now: false }]);
        expect(await reader.getRawEnergyData('site', jan.monthStart, jan.monthEnd)).toEqual(before);
        expect(await payloadless()).toBe(31);
    });

    it('retries under a revision key when an orphan holds the plain key', async () => {
        const o = objects();
        await o.put('v1/site/2026-01.bin', Buffer.from('orphan'));
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const jan = bounds('2026-01');
        await writeMonth(store, jan);
        const result = await archiveMonth({ store, objects: o, prefix: '' }, jan);
        expect(result.key).toMatch(/^v1\/site\/2026-01\.[0-9a-f]{8}\.bin$/);
        expect(result.attached).toBe(31);
        expect((await o.getRange('v1/site/2026-01.bin', 0, 6)).toString()).toBe('orphan');
    });

    it('does not attach when verification fails, and tombstones the new object', async () => {
        const o = objects();
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const jan = bounds('2026-01');
        await writeMonth(store, jan);
        o.failNext('getRange', new Error('boom'));
        await expect(archiveMonth({ store, objects: o, prefix: '' }, jan)).rejects.toThrow('boom');
        expect(await payloadless()).toBe(0);
        expect(await tombstones()).toEqual([{ bucket: 'test-bucket', object_key: 'v1/site/2026-01.bin', delete_now: false }]);
    });

    it('still tombstones the uploaded object when the caller deadline expires mid-archive', async () => {
        const o = objects();
        // Like the app's pool proxy: refuses to query inside an aborted deadline scope.
        const guarded = new Proxy(pool, { get(target, prop) { checkIoDeadline(); const v = Reflect.get(target, prop, target); return typeof v === 'function' ? v.bind(target) : v; } });
        const store = new CompactHistoryStore(guarded, 15000, undefined, o);
        const jan = bounds('2026-01');
        await writeMonth(new CompactHistoryStore(pool, 15000, undefined, o), jan);
        const caller = new AbortController();
        await expect(withIoDeadline(5000, () => archiveMonth({ store, objects: o, prefix: '', beforeAttach: async () => {
            caller.abort(new IoDeadlineError());
            checkIoDeadline();
        } }, jan), caller.signal)).rejects.toBeInstanceOf(IoDeadlineError);
        // Cleanup runs detached from the aborted caller; wait for it.
        for (let i = 0; i < 50 && (await tombstones()).length === 0; i++) await new Promise(r => setTimeout(r, 40));
        expect(await tombstones()).toEqual([{ bucket: 'test-bucket', object_key: 'v1/site/2026-01.bin', delete_now: false }]);
    });

    it('deletes the new object at once when the site is deleted before attaching', async () => {
        const o = objects();
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const jan = bounds('2026-01');
        await writeMonth(store, jan);
        try {
            const result = await archiveMonth({ store, objects: o, prefix: '', beforeAttach: async () => {
                // Account deletion commits while the upload is in flight.
                await pool.query(`DELETE FROM "EnergyDayArchive" WHERE site_id='site'`);
                await pool.query(`DELETE FROM "Site" WHERE id='site'`);
            } }, jan);
            expect(result.attached).toBe(0);
            expect(await o.head(result.key)).toBeNull();
            expect(await tombstones()).toEqual([{ bucket: 'test-bucket', object_key: result.key, delete_now: true }]);
        } finally {
            await pool.query(`INSERT INTO "Site" VALUES ('site','America/Chicago') ON CONFLICT DO NOTHING`);
        }
    });

    it('throws ArchiveBusyError when the site writer lock is held, leaving rows untouched', async () => {
        const o = objects();
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const jan = bounds('2026-01');
        await writeMonth(store, jan);
        const holder = await pool.connect();
        try {
            await holder.query('BEGIN');
            await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('compact-energy:'||$1::text,0))", ['site']);
            await expect(archiveMonth({ store, objects: o, prefix: '' }, jan)).rejects.toBeInstanceOf(ArchiveBusyError);
        } finally { await holder.query('ROLLBACK'); holder.release(); }
        expect(await payloadless()).toBe(0);
        expect((await tombstones()).length).toBe(1);
    });
});
