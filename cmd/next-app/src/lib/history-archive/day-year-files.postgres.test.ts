import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { addDaysInSiteTimezone, parseSiteLocalDateToMidnight } from '../date-utils';
import { CompactHistoryStore } from '../prototypes/compact-history-store';
import { MemoryObjectStore } from './memory-object-store';
import { archiveMonth, type ArchiveCandidate } from './archive-month';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { dayRecordJson } from '../day-records';
import { buildYearFile, findYearFileCandidates, readCurrentYearFiles, YEAR_FILE_SCHEMA, type YearFileCandidate } from './day-year-files';
import { convertDayChecksums } from './convert-day-checksums';
import { DAY_GAP_HEAL_DAYS } from '../prototypes/day-attribution';
import { siteAuthRestoredSql, siteConnectionUserSql } from '../site-outage-sql';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../db-migrations/', import.meta.url);

describe.skipIf(!socket)('settled year day files on private local PostgreSQL', { timeout: 120000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `day_year_files_test_${randomUUID().replaceAll('-', '')}`;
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
    const months = (year: number, from = 1) => Array.from({ length: 13 - from }, (_, i) => bounds(`${year}-${String(from + i).padStart(2, '0')}`));
    const find = (now: string, bucket = 'test-bucket') => findYearFileCandidates(pool, new Date(now), { limit: 10, siteIds: null, bucket });
    const settledNow = new Date('2026-02-01T12:00:00Z');
    /** Writes and archives every month of 2025 (three days each). */
    const archiveYear = async (store: CompactHistoryStore, o: MemoryObjectStore) => {
        for (const c of months(2025)) { await writeMonth(store, c); await archiveMonth({ store, objects: o, prefix: '' }, c); }
    };
    const body = (o: MemoryObjectStore, key: string) => JSON.parse(gunzipSync(o.bytes(key)!).toString('utf8'));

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
            '_compact_day_range_verification.sql', '_history_archive_r2.sql', '_day_year_files.sql', '_day_row_footprint.sql', '_day_checksums_bytea.sql']) {
            const f = files.find(n => n.endsWith(suffix));
            if (!f) throw new Error(`Missing migration ${suffix}`);
            await apply(f);
        }
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "EnergyDayArchive", "ArchiveObjectTombstone", "SiteDayYearFile" CASCADE');
        await pool.query(`UPDATE "User" SET auth_restored_at = NULL`);
    });
    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });

    it('is a candidate only once the year is settled and every non-empty day is archived', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        const all = months(2025);
        for (const c of all) await writeMonth(store, c);
        for (const c of all.slice(0, 11)) await archiveMonth({ store, objects: o, prefix: '' }, c);
        expect(await find('2026-02-01T12:00:00Z')).toEqual([]);
        await archiveMonth({ store, objects: o, prefix: '' }, all[11]);
        expect(await find('2026-01-15T05:59:00Z')).toEqual([]);
        const found = await find('2026-01-15T06:00:00Z');
        expect(found).toEqual([{ siteId: 'site', timezone: tz, year: 2025, digest: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
    });

    it('writes the days exactly as /days serves them and lists the file while it matches', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const [candidate] = await find(settledNow.toISOString());
        const result = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
        expect(result).toMatchObject({ status: 'written', days: 36, removed: 0 });
        if (result.status !== 'written') throw new Error('not written');
        expect(result.key).toMatch(/^v1\/site\/days\/2025\.[0-9a-f]{16}\.json\.gz$/);
        expect(o.contentType(result.key)).toBe('application/gzip');

        const start = parseSiteLocalDateToMidnight('2025-01-01', tz), end = parseSiteLocalDateToMidnight('2026-01-01', tz);
        const expected = (await store.readEnergyDays('site', start, end, null, 400)).map(d => dayRecordJson(d, tz, new Set()));
        expect(body(o, result.key)).toEqual({ version: 1, timeZone: tz, year: 2025, days: expected });

        const files = await readCurrentYearFiles(pool, 'site', 'test-bucket', settledNow);
        expect(files).toEqual([{ year: 2025, objectKey: result.key, bytes: result.bytes, dayCount: 36, digest: candidate.digest,
            sha256: createHash('sha256').update(o.bytes(result.key)!).digest('hex') }]);
        expect(await find(settledNow.toISOString())).toEqual([]);
        // Another site and another bucket see nothing.
        expect(await readCurrentYearFiles(pool, 'other', 'test-bucket', settledNow)).toEqual([]);
        expect(await readCurrentYearFiles(pool, 'site', 'prod-bucket', settledNow)).toEqual([]);
        expect(await find(settledNow.toISOString(), 'prod-bucket')).toHaveLength(1);
    });

    it('stops listing a file the moment a day in its year changes, and rebuilds it under a new key', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const [first] = await find(settledNow.toISOString());
        const built = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, first);
        if (built.status !== 'written') throw new Error('not written');

        // A refetch rewrites one March day inline: the file is stale at once, and not rebuilt until March is archived again.
        const march = months(2025)[2];
        const d = addDaysInSiteTimezone(march.monthStart, 14, tz);
        expect((await store.writeDay('site', d, samplesFor(d, 99), new Date('2026-04-10T12:00:00Z'), writeNow)).status).toBe('written');
        expect(await readCurrentYearFiles(pool, 'site', 'test-bucket', settledNow)).toEqual([]);
        expect(await find(settledNow.toISOString())).toEqual([]);
        await archiveMonth({ store, objects: o, prefix: '' }, march);
        const [second] = await find(settledNow.toISOString());
        expect(second.digest).not.toBe(first.digest);

        const rebuilt = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, second);
        if (rebuilt.status !== 'written') throw new Error('not written');
        expect(rebuilt.key).not.toBe(built.key);
        expect(rebuilt.removed).toBe(1);
        expect(o.bytes(built.key)).toBeUndefined();
        const day = body(o, rebuilt.key).days.find((r: { dayStart: string }) => r.dayStart === d.toISOString());
        expect(day.fetchedAt).toBe('2026-04-10T12:00:00.000Z');
        expect((await readCurrentYearFiles(pool, 'site', 'test-bucket', settledNow)).map(f => f.objectKey)).toEqual([rebuilt.key]);
    });

    it('records nothing when a day changes while the file is being built, and removes the unrecorded object', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const [candidate] = await find(settledNow.toISOString());
        const d = addDaysInSiteTimezone(months(2025)[5].monthStart, 14, tz);
        const result = await buildYearFile({
            pool, store, objects: o, prefix: '', now: settledNow,
            beforeRecord: async () => { await store.writeDay('site', d, samplesFor(d, 42), new Date('2026-04-11T12:00:00Z'), writeNow); },
        }, candidate);
        expect(result).toEqual({ status: 'changed' });
        expect((await pool.query('SELECT 1 FROM "SiteDayYearFile"')).rowCount).toBe(0);
        const left: string[] = [];
        for await (const k of o.list('v1/site/days/')) left.push(k);
        expect(left).toEqual([]);
    });

    it('goes stale when an empty day stops being final because the owner re-authorized', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const d = addDaysInSiteTimezone(months(2025)[6].monthStart, 3, tz);
        expect((await store.writeDay('site', d, [], new Date('2025-12-01T12:00:00Z'), writeNow)).status).toBe('checked-empty');
        const [candidate] = await find(settledNow.toISOString());
        const built = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
        if (built.status !== 'written') throw new Error('not written');
        expect(body(o, built.key).days.find((r: { status: string }) => r.status === 'empty')).toMatchObject({ final: true });
        await pool.query(`UPDATE "User" SET auth_restored_at = '2026-01-25T00:00:00Z'`);
        expect(await readCurrentYearFiles(pool, 'site', 'test-bucket', settledNow)).toEqual([]);
        const [again] = await find(settledNow.toISOString());
        const rebuilt = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, again as YearFileCandidate);
        if (rebuilt.status !== 'written') throw new Error('not written');
        expect(body(o, rebuilt.key).days.find((r: { status: string }) => r.status === 'empty')).toMatchObject({ final: false });
    });

    it('reuses an identical object already at its key', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const [candidate] = await find(settledNow.toISOString());
        const first = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
        await pool.query('DELETE FROM "SiteDayYearFile"');
        const second = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
        expect(second).toEqual(first);
    });

    it('drops the file rows with the site', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const [candidate] = await find(settledNow.toISOString());
        await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
        await pool.query(`INSERT INTO "Site" (id, timezone) VALUES ('gone', 'America/Chicago')`);
        await pool.query(`INSERT INTO "SiteDayYearFile" (site_id, year, bucket, object_key, sha256, bytes, day_count, source_digest)
            VALUES ('gone', 2025, 'test-bucket', 'k', $1, 1, 0, 'x')`, ['a'.repeat(64)]);
        await pool.query(`DELETE FROM "Site" WHERE id = 'gone'`);
        expect((await pool.query('SELECT site_id FROM "SiteDayYearFile"')).rows).toEqual([{ site_id: 'site' }]);
    });

    it('serializes builders of one site-year, so a slower builder never deletes the published object', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const [candidate] = await find(settledNow.toISOString());
        let competing: Awaited<ReturnType<typeof buildYearFile>> | undefined;
        const first = await buildYearFile({
            pool, store, objects: o, prefix: '', now: settledNow,
            beforeRecord: async () => {
                // A second pass starts the same year while the first holds it.
                competing = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
            },
        }, candidate);
        expect(competing).toEqual({ status: 'busy' });
        if (first.status !== 'written') throw new Error('not written');
        const [row] = await readCurrentYearFiles(pool, 'site', 'test-bucket', settledNow);
        expect(row.objectKey).toBe(first.key);
        expect(o.bytes(row.objectKey)).toBeDefined();
        // The lock is released afterwards.
        await pool.query('DELETE FROM "SiteDayYearFile"');
        expect((await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate)).status).toBe('written');
    });

    it('cleans up only keys the recorded row does not reference', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        await o.put('v1/site/days/2025.ffffffffffffffff.json.gz', Buffer.from('orphan'));
        await o.put('v1/site/days/2024.ffffffffffffffff.json.gz', Buffer.from('other year'));
        const [candidate] = await find(settledNow.toISOString());
        const result = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
        expect(result).toMatchObject({ status: 'written', removed: 1 });
        const left: string[] = [];
        for await (const k of o.list('v1/site/days/')) left.push(k);
        expect(left.sort()).toEqual(['v1/site/days/2024.ffffffffffffffff.json.gz', (result as { key: string }).key].sort());
    });

    // Prod connects through Supavisor in transaction mode: a backend is only ours inside a transaction,
    // so the lock must be transaction-scoped (released by COMMIT/ROLLBACK, never by a later unlock).
    it('holds a transaction-scoped lock for the build and releases it on failure', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const [candidate] = await find(settledNow.toISOString());
        const advisoryHolders = async () => (await pool.query<{ state: string }>(
            `SELECT a.state FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
             WHERE l.locktype = 'advisory' AND l.granted AND a.datname = current_database()`)).rows.map(r => r.state);
        let during: string[] = [];
        await expect(buildYearFile({
            pool, store, objects: o, prefix: '', now: settledNow,
            beforeRecord: async () => { during = await advisoryHolders(); throw new Error('R2 went away'); },
        }, candidate)).rejects.toThrow('R2 went away');
        expect(during).toEqual(['idle in transaction']);
        expect(await advisoryHolders()).toEqual([]);
        expect((await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate)).status).toBe('written');
    });

    it('keeps the row\'s object when the publish never commits', async () => {
        const o = new MemoryObjectStore('test-bucket');
        const store = new CompactHistoryStore(pool, 15000, undefined, o);
        await archiveYear(store, o);
        const [first] = await find(settledNow.toISOString());
        const built = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, first);
        if (built.status !== 'written') throw new Error('not written');
        await pool.query(`UPDATE "SiteDayYearFile" SET source_digest = 'stale'`);
        const [again] = await find(settledNow.toISOString());
        // A new build of different bytes fails before its row commits: the old object must survive.
        await o.put('v1/site/days/2025.eeeeeeeeeeeeeeee.json.gz', Buffer.from('other'));
        await expect(buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow,
            beforeRecord: async () => { throw new Error('connection lost'); } }, again)).rejects.toThrow('connection lost');
        expect(o.bytes(built.key)).toBeDefined();
    });

    describe('payload checksums stored as bytea', () => {
        /**
         * The year digest exactly as it was computed from the hex `payload_checksum` column, before the bytea
         * twin existed. A year file is valid only while its row digest matches, so the digest must not move
         * when a checksum changes form, or every settled year file rebuilds.
         */
        const hexColumnDigest = async (now: Date): Promise<string> => (await pool.query<{ digest: string }>(
            `SELECT md5($3::text || ':' || string_agg(
                  (extract(epoch FROM a.day_start) * 1000)::bigint::text || '|' || a.status || '|'
                  || coalesce(a.payload_checksum, '') || '|'
                  || coalesce(((extract(epoch FROM a.fetched_at) * 1000)::bigint)::text, '') || '|'
                  || CASE WHEN a.status = 'empty' THEN
                       (a.fetched_at >= a.day_end
                        AND GREATEST(a.day_end, ${siteAuthRestoredSql()}) < $1::timestamptz - make_interval(days => ${DAY_GAP_HEAL_DAYS}))::text
                     ELSE '' END,
                  ',' ORDER BY a.day_start)) AS digest
             FROM "EnergyDayArchive" a
             JOIN "Site" s ON s.id = a.site_id
             LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()}
             WHERE a.status IS NOT NULL AND a.site_id = $2
               AND date_trunc('year', a.day_start AT TIME ZONE s.timezone) = timestamp '2025-01-01'`,
            [now, 'site', YEAR_FILE_SCHEMA])).rows[0].digest;
        const twinsOf = async () => (await pool.query<{ set: boolean }>(
            'SELECT payload_checksum_bin IS NOT NULL AS set FROM "EnergyDayArchive" ORDER BY day_start')).rows.map(r => r.set);

        it('keeps the year digest, the candidate list and the file listing unchanged across hex-only, converted and mixed rows', async () => {
            const o = new MemoryObjectStore('test-bucket');
            const store = new CompactHistoryStore(pool, 15000, undefined, o);
            await archiveYear(store, o);
            expect((await twinsOf()).every(Boolean)).toBe(true);
            const [candidate] = await find(settledNow.toISOString());
            expect(candidate.digest).toBe(await hexColumnDigest(settledNow));
            const built = await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
            if (built.status !== 'written') throw new Error('not written');

            // Rows written by the code before the bytea twins: hex only. The file stays current, nothing rebuilds.
            await pool.query('UPDATE "EnergyDayArchive" SET checksum_bin = NULL, payload_checksum_bin = NULL, metadata_checksum_bin = NULL, latest_checksum_bin = NULL');
            expect((await twinsOf()).some(Boolean)).toBe(false);
            expect(await find(settledNow.toISOString())).toEqual([]);
            expect((await readCurrentYearFiles(pool, 'site', 'test-bucket', settledNow))[0].digest).toBe(candidate.digest);

            // Half converted, then fully converted: still the same digest.
            expect(await convertDayChecksums(pool, { limit: 10 })).toBe(10);
            const mixed = await twinsOf();
            expect(mixed.some(Boolean) && !mixed.every(Boolean)).toBe(true);
            expect(await find(settledNow.toISOString())).toEqual([]);
            expect(await convertDayChecksums(pool, { limit: 1000 })).toBe(26);
            expect((await twinsOf()).every(Boolean)).toBe(true);
            expect(await find(settledNow.toISOString())).toEqual([]);
            const files = await readCurrentYearFiles(pool, 'site', 'test-bucket', settledNow);
            expect(files.map(f => ({ key: f.objectKey, digest: f.digest }))).toEqual([{ key: built.key, digest: candidate.digest }]);
            expect(await hexColumnDigest(settledNow)).toBe(candidate.digest);
        });

        it('still moves the year digest when a day really changes, to what the hex column would give', async () => {
            const o = new MemoryObjectStore('test-bucket');
            const store = new CompactHistoryStore(pool, 15000, undefined, o);
            await archiveYear(store, o);
            const [candidate] = await find(settledNow.toISOString());
            await buildYearFile({ pool, store, objects: o, prefix: '', now: settledNow }, candidate);
            const march = months(2025)[2];
            const d = addDaysInSiteTimezone(march.monthStart, 14, tz);
            await store.writeDay('site', d, samplesFor(d, 99), new Date('2026-04-10T12:00:00Z'), writeNow);
            await archiveMonth({ store, objects: o, prefix: '' }, march);
            const [changed] = await find(settledNow.toISOString());
            expect(changed.digest).not.toBe(candidate.digest);
            expect(changed.digest).toBe(await hexColumnDigest(settledNow));
        });
    });
});

