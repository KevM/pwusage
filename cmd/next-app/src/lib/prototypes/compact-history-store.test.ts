import {EnergyRepo} from '../energy-repo';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidateTag } from 'next/cache';

// Observe closed-day cache invalidation (a no-op outside Next.js otherwise).
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), unstable_cache: (fn: () => unknown) => fn }));
import { Pool } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import {addDaysInSiteTimezone,parseSiteLocalDateToMidnight} from '../date-utils';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { CompactHistoryStore } from './compact-history-store';
import { encodeDaySamples, toSample } from './compact-energy';
import { buildDayMetadataV3 } from './compact-day-metadata';
import type { DayAttribution } from './day-attribution';
import {latestStoredSampleSql} from '../latest-stored-sample-sql';
import { CompactHistoryReader } from './compact-history-reader';
import { readMobileHistoryRevision } from '../mobile-history-revision';
import { MemoryObjectStore } from '../history-archive/memory-object-store';
import { newHistoryReadStats } from '../history-read-stats';
import { packArchiveObject } from '../history-archive/archive-object';
import type { Tariff } from '../db-types';
import { ArchiveReadError } from '../history-archive/object-store';
import { compactDayRows } from '../history-archive/compact-day-rows';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const start = new Date('2026-01-01T06:00:00Z');
const end = new Date('2026-01-02T06:00:00Z');
const now = new Date('2026-01-03T06:00:00Z');
// Never fall back to DATABASE_URL. Integration fixtures are synthetic and disposable.
// These tests run multiple real transactions; shared CI runners can exceed
// Vitest's 5s unit-test default even when the database operations succeed.
describe.skipIf(!socket)('compact persistence on private local PostgreSQL', { timeout: 30000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `compact_history_test_${randomUUID().replaceAll('-','')}`;
    let store: CompactHistoryStore;
    let archiveR2Sql = '';
    let footprintSql = '';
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
        await pool.query(readFileSync(new URL('../../../db-migrations/20260524_120000_tariff_versioning.sql', import.meta.url), 'utf8'));
        await pool.query(readFileSync(new URL('../../../db-migrations/20261007093013_compact_energy_history.sql', import.meta.url), 'utf8'));
        await pool.query(readFileSync(new URL('../../../db-migrations/20261007094607_compact_energy_day_metadata.sql', import.meta.url), 'utf8'));
        await pool.query(readFileSync(new URL('../../../db-migrations/20261007122207_compact_energy_scalar_reads.sql',import.meta.url),'utf8'));
        await pool.query(readFileSync(new URL('../../../db-migrations/20261007132054_compact_energy_latest_projection.sql',import.meta.url),'utf8'));
        await pool.query(readFileSync(new URL('../../../db-migrations/20261007134255_compact_energy_payload_integrity.sql',import.meta.url),'utf8'));
        await pool.query(readFileSync(new URL('../../../db-migrations/20261007144600_compact_energy_trim_recovery.sql',import.meta.url),'utf8'));
        await pool.query(readFileSync(new URL('../../../db-migrations/20261007190945_history_archive_job.sql',import.meta.url),'utf8'));
        await pool.query(readFileSync(new URL('../../../db-migrations/20261024180000_history_archive_all_sites.sql',import.meta.url),'utf8'));
        // Applied twice: migrations must be idempotent.
        for(let run=0;run<2;run++) await pool.query(readFileSync(new URL('../../../db-migrations/20261024190000_day_record_v2_schema.sql',import.meta.url),'utf8'));
        for(let run=0;run<2;run++) await pool.query(readFileSync(new URL('../../../db-migrations/20261025120000_day_record_empty_days.sql',import.meta.url),'utf8'));
        for(let run=0;run<2;run++) await pool.query(readFileSync(new URL('../../../db-migrations/20261025131043_day_record_empty_status.sql',import.meta.url),'utf8'));
        // The single compact store: raw EnergyData, its trigger and the archive job's tables go.
        for(let run=0;run<2;run++) await pool.query(readFileSync(new URL('../../../db-migrations/20261027120000_drop_energy_data.sql',import.meta.url),'utf8'));
        for(let run=0;run<2;run++) await pool.query(readFileSync(new URL('../../../db-migrations/20261027180001_drop_legacy_day_record_state.sql',import.meta.url),'utf8'));
        await pool.query("ALTER TABLE \"Site\" ADD COLUMN user_id text DEFAULT 'owner'");
        await pool.query(`CREATE TABLE "User" (id text PRIMARY KEY, auth_restored_at timestamptz); INSERT INTO "User" VALUES ('owner', NULL)`);
        const migrationDir = new URL('../../../db-migrations/', import.meta.url);
        const migrations = readdirSync(migrationDir);
        for (const suffix of ['_historic_effective_tariffs.sql', '_tariff_reference_periods.sql', '_urdb_estimated_rate_plans.sql', '_compact_day_range_verification.sql']) {
            const migration = migrations.find(file => file.endsWith(suffix));
            if (!migration) throw new Error(`Missing migration ${suffix}`);
            await pool.query(readFileSync(new URL(migration, migrationDir), 'utf8'));
        }
        const archiveR2 = migrations.find(file => file.endsWith('_history_archive_r2.sql'));
        if (!archiveR2) throw new Error('Missing migration _history_archive_r2.sql');
        archiveR2Sql = readFileSync(new URL(archiveR2, migrationDir), 'utf8');
        for (let run = 0; run < 2; run++) await pool.query(archiveR2Sql);
        const footprint = migrations.find(file => file.endsWith('_day_row_footprint.sql'));
        if (!footprint) throw new Error('Missing migration _day_row_footprint.sql');
        footprintSql = readFileSync(new URL(footprint, migrationDir), 'utf8');
        for (let run = 0; run < 2; run++) await pool.query(footprintSql);
        const checksums = migrations.find(file => file.endsWith('_day_checksums_bytea.sql'));
        if (!checksums) throw new Error('Missing migration _day_checksums_bytea.sql');
        for (let run = 0; run < 2; run++) await pool.query(readFileSync(new URL(checksums, migrationDir), 'utf8'));
        const bridge = migrations.find(file => file.endsWith('_day_checksums_binary_writers.sql'));
        if (!bridge) throw new Error('Missing migration _day_checksums_binary_writers.sql');
        await pool.query(readFileSync(new URL(bridge, migrationDir), 'utf8'));
        store = new CompactHistoryStore(pool,15000,async client=>{await client.query('SELECT 1');});
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "EnergyDayArchive", "DayAttribution" CASCADE');
        await pool.query(`UPDATE "Site" SET timezone='America/Chicago' WHERE id='site'`);
        await pool.query(`UPDATE "User" SET auth_restored_at=NULL`);
    });
    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });
    const jobOptions={now:new Date('2026-01-10T12:00:00Z')};
    const daySamples=(solar=3)=>Array.from({length:288},(_,n)=>({site_id:'site',timestamp:new Date(+start+n*300000),tariff_id:1,tariff_schedule_id:2,
        load_power:20,solar_power:solar,grid_power:10,battery_power:-2,battery_soc:n%12===0?50:null}));
    const fetched=new Date('2026-01-09T12:00:00Z');
    it('projects the open day only when its samples and tariff match the bill window', async () => {
        const cutoff = new Date(+start + 600000);
        const currentDay = {
            start, cutoff,
            segments: [{ offset: 0, tariffId: 1, scheduleId: 2 }],
        };
        const reader = new CompactHistoryReader(store, 'America/Chicago');
        const read = () => reader.getBillingSnapshot('site', start, end, currentDay, true);
        const empty = { aggregates: [], coverage: [] };
        await expect(read()).resolves.toEqual(empty);
        await store.writeDay('site', start, [], new Date(+start + 300000), cutoff);
        await expect(read()).resolves.toEqual(empty);
        await store.writeDay('site', start, daySamples().slice(0, 2), cutoff, cutoff);
        await expect(read()).resolves.toMatchObject({
            aggregates: [{ day: start, tariff_id: 1, tariff_schedule_id: 2, grid_power: 20 }],
            coverage: [{ count: 2, first: start, last: new Date(+start + 300000), open: true }],
        });
        await expect(reader.getBillingSnapshot('site', start, end, {
            ...currentDay, cutoff: new Date(+start + 300000),
        }, true)).resolves.toBeNull();
        await expect(reader.getBillingSnapshot('site', start, end, {
            ...currentDay, segments: [{ offset: 0, tariffId: 1, scheduleId: 3 }],
        }, true)).resolves.toBeNull();
        const nextSample = { ...daySamples()[0], timestamp: end };
        await store.writeDay('site', end, [nextSample], new Date(+end + 600000), new Date(+end + 600000));
        await expect(reader.getBillingSnapshot('site', start, end, {
            ...currentDay, cutoff: new Date(+end + 600000),
        }, true)).resolves.toBeNull();
    });
    it('writes a whole day from samples as the only copy, readable and billable',async()=>{
        const samples=daySamples();
        const result=await store.writeDay('site',start,samples,fetched,jobOptions.now);
        expect(result).toMatchObject({status:'written',attributionComplete:true,dayStatus:'complete',revision:expect.any(String)});
        expect((await pool.query('SELECT sample_count,format_version,metadata_version,status FROM "EnergyDayArchive"')).rows)
            .toEqual([{sample_count:288,format_version:2,metadata_version:3,status:'complete'}]);
        const reader=new CompactHistoryReader(store,'America/Chicago');
        expect(await reader.getRawEnergyData('site',start,end)).toEqual(samples);
        expect((await reader.getDailyCoverage('site',start,end,'America/Chicago'))[0]).toMatchObject({count:288,archived:true});
        expect((await pool.query('SELECT count(*)::int AS n FROM "EnergyDaySummary"')).rows[0].n).toBeGreaterThan(0);
    });
    it('advances finality on an identical day without replacing its energy revision', async () => {
        const samples = daySamples();
        const first = await store.writeDay('site', start, samples, fetched, jobOptions.now);
        const newer = new Date(+fetched + 1);
        expect(await store.writeDay('site', start, samples, newer, jobOptions.now))
            .toMatchObject({ status: 'unchanged', revision: first.revision });
        expect((await pool.query('SELECT revision, fetched_at FROM "EnergyDayArchive"')).rows)
            .toEqual([{ revision: first.revision, fetched_at: newer }]);

        const changed = await store.writeDay('site', start, daySamples(4), new Date(+newer + 1), jobOptions.now);
        expect(changed.status).toBe('written');
        expect(changed.revision).not.toBe(first.revision);
    });
    it('keeps today\'s samples visible when a day record ends after the read boundary', async () => {
        await store.writeDay('site', start, daySamples(), fetched, jobOptions.now);
        const midday = new Date(+start + 12 * 60 * 60 * 1000);
        const revision = await readMobileHistoryRevision('site', start, midday, start, pool);
        expect(revision.hasFutureSamples).toBe(true);
        expect(revision.latest).toEqual(midday);
    });
    it('repairs a corrupt summary even when the next fetch returns identical samples', async () => {
        const samples = daySamples();
        const first = await store.writeDay('site', start, samples, fetched, jobOptions.now);
        await pool.query('UPDATE "EnergyDaySummary" SET load_power = load_power + 1');
        const repaired = await store.writeDay('site', start, samples, new Date(+fetched + 1), jobOptions.now);
        expect(repaired.status).toBe('written');
        expect(repaired.revision).not.toBe(first.revision);
        await expect(new CompactHistoryReader(store, 'America/Chicago').getRawEnergyData('site', start, end))
            .resolves.toEqual(samples);
    });
    it('counts an open day written straight from Tesla by its stored samples for the gap-heal pre-check',async()=>{
        // 100 of 288 slots, ended 8 days ago: open, so not settled.
        expect(await store.writeDay('site',start,daySamples().slice(0,100),fetched,jobOptions.now)).toMatchObject({status:'written',dayStatus:'open'});
        const later=addDaysInSiteTimezone(end,1,'America/Chicago');
        expect((await EnergyRepo.countAlignedSamples([{siteId:'site',start,end:later}],pool)).get('site')).toBe(100);
        expect((await new CompactHistoryReader(store,'America/Chicago').getDailyCoverage('site',start,end,'America/Chicago'))[0])
            .toMatchObject({count:100,archived:false});
    });
    it('refuses samples off the 5-minute grid, which would make the slot count meaningless',async()=>{
        const samples=daySamples().map((r,n)=>({...r,timestamp:new Date(+r.timestamp+(n%2?1000:0))}));
        await expect(store.writeDay('site',start,samples,fetched,jobOptions.now)).rejects.toThrow(/grid/);
        expect((await pool.query('SELECT count(*)::int AS n FROM "EnergyDayArchive"')).rows[0].n).toBe(0);
    });
    it('finds the newest stored sample in day records, skipping empty ones',async()=>{
        const latest=async(site='site')=>(await pool.query<{at:Date|null}>(`SELECT ${latestStoredSampleSql('$1')} AS at`,[site])).rows[0].at;
        expect(await latest()).toBeNull();
        await store.writeDay('site',start,daySamples(),fetched,jobOptions.now);
        expect(await latest()).toEqual(daySamples().at(-1)!.timestamp);
        const next=addDaysInSiteTimezone(start,1,'America/Chicago');
        expect(await store.writeDay('site',next,[],fetched,jobOptions.now)).toEqual({status:'checked-empty'});
        expect(await latest()).toEqual(daySamples().at(-1)!.timestamp);
        expect(await latest('other')).toBeNull();
    });
    it('replaces the day only from a newer fetch, as Tesla is the source of truth',async()=>{
        const first=await store.writeDay('site',start,daySamples(3),fetched,jobOptions.now);
        const newer=new Date(+fetched+60000);
        const second=await store.writeDay('site',start,daySamples(7),newer,jobOptions.now);
        expect(second).toMatchObject({status:'written'});expect(second.revision).not.toBe(first.revision);
        expect((await pool.query('SELECT count(*)::int AS n,max(fetched_at) AS at FROM "EnergyDayArchive"')).rows[0]).toEqual({n:1,at:newer});
        const solar=async()=>(await new CompactHistoryReader(store,'America/Chicago').getRawEnergyData('site',start,end))[0].solar_power;
        expect(await solar()).toBe(7);
        // An older, slower fetch (or the same fetch retried) never overwrites the newer one.
        for(const at of [fetched,newer]) expect(await store.writeDay('site',start,daySamples(1),at,jobOptions.now)).toEqual({status:'superseded',revision:second.revision});
        expect(await solar()).toBe(7);
        expect((await pool.query('SELECT revision FROM "EnergyDayArchive"')).rows[0].revision).toBe(second.revision);
    });
    it('reports a recent short record as open for planning, and its fetch state',async()=>{
        await store.writeDay('site',start,daySamples().slice(0,287),fetched,jobOptions.now);
        expect((await new CompactHistoryReader(store,'America/Chicago').getDailyCoverage('site',start,end,'America/Chicago'))[0])
            .toMatchObject({count:287,archived:false,open:true});
        expect(await store.getDayRecordState('site',start)).toEqual({status:'open',fetchedAt:fetched});
        await store.writeDay('site',start,daySamples(),new Date(+fetched+1),jobOptions.now);
        const complete=(await new CompactHistoryReader(store,'America/Chicago').getDailyCoverage('site',start,end,'America/Chicago'))[0];
        expect(complete).toMatchObject({archived:true});expect(complete.open).toBeUndefined();
        expect(await store.getDayRecordState('site',end)).toBeNull();
    });
    it('refuses days not yet begun, foreign samples, future or invalid fetch times, and ignores an empty day',async()=>{
        await expect(store.writeDay('site',start,daySamples(),new Date(+start-1),new Date(+start-1))).rejects.toThrow();
        await expect(store.writeDay('site',start,[{...daySamples()[0],site_id:'other'}],fetched,jobOptions.now)).rejects.toThrow();
        await expect(store.writeDay('site',start,[{...daySamples()[0],timestamp:end}],fetched,jobOptions.now)).rejects.toThrow();
        await expect(store.writeDay('site',start,daySamples(),new Date(+jobOptions.now+1),jobOptions.now)).rejects.toThrow();
        await expect(store.writeDay('site',start,daySamples(),new Date(NaN),jobOptions.now)).rejects.toThrow();
        expect(await store.writeDay('site',start,[],fetched,jobOptions.now)).toEqual({status:'checked-empty'});
        // The day's record says Tesla answered it with nothing: no payload, digests, projection or summaries.
        expect((await pool.query(`SELECT status,format_version,metadata_version,sample_count,expected_slots,payload,checksum,codec,axis,payload_checksum,
            metadata_checksum,first_timestamp,last_timestamp,max_interior_gap_ms,latest_metadata,latest_checksum,attribution,attribution_complete,fetched_at
            FROM "EnergyDayArchive"`)).rows).toEqual([{status:'empty',format_version:2,metadata_version:3,sample_count:0,expected_slots:288,payload:null,checksum:null,
            codec:null,axis:null,payload_checksum:null,metadata_checksum:null,first_timestamp:null,last_timestamp:null,max_interior_gap_ms:null,latest_metadata:null,
            latest_checksum:null,attribution:null,attribution_complete:false,fetched_at:fetched}]);
        expect((await pool.query('SELECT count(*)::int AS n FROM "EnergyDaySummary"')).rows[0].n).toBe(0);
        expect(await store.getDayRecordState('site',start)).toEqual({status:'empty',fetchedAt:fetched});
    });
    describe('writeDay for open days (day record v2)',()=>{
        const samplesAt=(day:Date,count:number,solar=3,site='site')=>Array.from({length:count},(_,n)=>({site_id:site,timestamp:new Date(+day+n*300000),
            load_power:20,solar_power:solar,grid_power:n%3?10:-4,battery_power:-2,battery_soc:n%12===0?40+n/12:null}));
        it('writes today while it is in progress and replaces it from each newer fetch',async()=>{
            const reader=new CompactHistoryReader(store,'America/Chicago');
            // 06:00 local on the day: 72 samples so far.
            const morning=new Date(+start+6*3600000+90000);
            const first=await store.writeDay('site',start,samplesAt(start,72),morning,morning);
            expect(first).toMatchObject({status:'written',dayStatus:'open',attributionComplete:true});
            const row=(await pool.query('SELECT status,sample_count,expected_slots,public.day_attribution_of(attribution,attribution_id) AS attribution,fetched_at FROM "EnergyDayArchive"')).rows[0];
            expect(row).toEqual({status:'open',sample_count:72,expected_slots:288,fetched_at:morning,
                attribution:{timelineRevision:'effective-tariff:1',segments:[{offset:0,tariffId:1,scheduleId:2}]}});
            expect(await reader.getRawEnergyData('site',start,morning)).toHaveLength(72);
            expect(await store.getLatestTimestamp('site',morning)).toEqual(new Date(+start+71*300000));
            expect((await store.getLatestEnergyData('site',morning))?.timestamp).toEqual(new Date(+start+71*300000));
            expect(await store.getLatestBatterySoc('site',start,morning)).toEqual({timestamp:new Date(+start+60*300000),value:45});
            // Coverage and billing for the day so far, from the open record.
            const window=await reader.getCycleAggregatesAndCoverage('site',start,morning,'America/Chicago');
            expect(window.coverage).toEqual([expect.objectContaining({count:72})]);
            expect(window.aggregates).toEqual([expect.objectContaining({tariff_schedule_id:2,load_power:20*72})]);
            const later=new Date(+morning+300000);
            expect(await store.writeDay('site',start,samplesAt(start,73),later,later)).toMatchObject({status:'written',dayStatus:'open'});
            expect(await store.getLatestTimestamp('site',later)).toEqual(new Date(+start+72*300000));
            // Planning still sees today as incomplete.
            expect((await EnergyRepo.countAlignedSamples([{siteId:'site',start,end}],pool)).get('site')).toBe(73);
        });
        it('versions each stored day from row metadata alone, so an HTTP revalidation never reads a payload',async()=>{
            const tz='America/Chicago',day=(n:number)=>addDaysInSiteTimezone(start,n,tz),at=(d:Date,days:number)=>new Date(+d+days*86400000);
            expect(await store.writeDay('site',day(0),samplesAt(day(0),288),at(day(1),1),at(day(1),1))).toMatchObject({status:'written'});
            expect(await store.writeDay('site',day(1),[],at(day(2),1),at(day(2),1))).toEqual({status:'checked-empty'});
            const select=vi.spyOn(pool,'query');
            const versions=await store.getDayVersions('site',day(0),day(3),at(day(2),20));
            const sql=String(select.mock.calls[0][0]);
            select.mockRestore();
            expect(sql).not.toMatch(/\bpayload\b(?!_checksum)/);
            const first=(await pool.query(`SELECT revision,payload_checksum FROM "EnergyDayArchive" WHERE site_id='site' AND day_start=$1`,[day(0)])).rows[0];
            expect(versions).toEqual([
                {dayStart:day(0),status:'complete',fetchedAt:at(day(1),1),expectedSlots:288,revision:first.revision,payloadChecksum:first.payload_checksum,settledEmpty:false},
                {dayStart:day(1),status:'empty',fetchedAt:at(day(2),1),expectedSlots:expect.any(Number),revision:expect.any(String),payloadChecksum:null,settledEmpty:true},
            ]);
            // Inside the gap-heal window the empty answer is not settled yet.
            expect((await store.getDayVersions('site',day(0),day(3),at(day(2),5)))[1].settledEmpty).toBe(false);
            // A refetch with different samples is a new revision and checksum.
            expect(await store.writeDay('site',day(0),samplesAt(day(0),288).map(s=>({...s,load_power:s.load_power+1})),at(day(1),2),at(day(1),2))).toMatchObject({status:'written'});
            const [rewritten]=await store.getDayVersions('site',day(0),day(1),at(day(2),20));
            expect(rewritten.revision).not.toBe(first.revision);
            expect(rewritten.payloadChecksum).not.toBe(first.payload_checksum);
            expect(rewritten.fetchedAt).toEqual(at(day(1),2));
        });
        it('keeps an empty outage day unsettled for a gap-heal window after Tesla access comes back',async()=>{
            const at=(days:number)=>new Date(+end+days*86400000);
            await pool.query(`UPDATE "User" SET auth_restored_at=$1 WHERE id='owner'`,[at(20)]);
            expect(await store.writeDay('site',start,[],at(21),at(21))).toEqual({status:'checked-empty'});
            expect((await store.getEmptyDays('site',start,end,at(30)))[0].settled).toBe(false);
            expect(await store.getSettledEmptyDays('site',start,end,at(35))).toEqual([start]);
        });
        it('records an empty interior day as checked, never a failed or unmade fetch, and settles it by age',async()=>{
            const tz='America/Chicago',day=(n:number)=>addDaysInSiteTimezone(start,n,tz),at=(d:Date,days:number)=>new Date(+d+days*86400000);
            const marker=async()=>(await pool.query(`SELECT day_start,fetched_at AS checked_at FROM "EnergyDayArchive" WHERE status='empty' ORDER BY day_start`)).rows;
            const settled=(asOf:Date)=>store.getSettledEmptyDays('site',day(0),day(4),asOf);
            // Tesla has days 0 and 2 but answers day 1, between them, with no samples.
            expect(await store.writeDay('site',day(0),samplesAt(day(0),288),at(day(1),1),at(day(1),1))).toMatchObject({status:'written'});
            expect(await store.writeDay('site',day(1),[],at(day(2),1),at(day(2),1))).toEqual({status:'checked-empty'});
            expect(await store.writeDay('site',day(2),samplesAt(day(2),288),at(day(3),1),at(day(3),1))).toMatchObject({status:'written'});
            // Planning's coverage carries each record's fetch time.
            expect((await new CompactHistoryReader(store,tz).getDailyCoverage('site',day(0),day(1),tz))[0]).toMatchObject({count:288,fetchedAt:at(day(1),1)});
            // Day 3's fetch failed (fetchDayForWrite throws before writeDay), so it has no record: never fetched.
            expect(await marker()).toEqual([{day_start:day(1),checked_at:at(day(2),1)}]);
            // Retried like an open day inside the gap-heal window, settled after it.
            expect(await settled(at(day(2),5))).toEqual([]);
            expect(await settled(at(day(2),20))).toEqual([day(1)]);
            // Planning sees every empty record with its check time, settled or not.
            expect(await store.getEmptyDays('site',day(0),day(4),at(day(2),5))).toEqual([{dayStart:day(1),fetchedAt:at(day(2),1),settled:false}]);
            expect(await store.getEmptyDays('site',day(0),day(4),at(day(2),20))).toEqual([{dayStart:day(1),fetchedAt:at(day(2),1),settled:true}]);
            // An older empty answer never moves the check back.
            expect(await store.writeDay('site',day(1),[],at(day(2),0.5),at(day(2),20))).toEqual({status:'checked-empty'});
            expect((await marker())[0].checked_at).toEqual(at(day(2),1));
            // A check made before the day ended is not Tesla's final answer.
            expect(await store.writeDay('site',day(3),[],at(day(3),0.5),at(day(3),0.5))).toEqual({status:'checked-empty'});
            expect(await settled(at(day(4),20))).toEqual([day(1)]);
            // Samples that appear later replace the empty record, even from a request made before its empty answer
            // (an empty answer after published samples is a Tesla failure).
            expect(await store.writeDay('site',day(1),samplesAt(day(1),12),at(day(2),0.75),at(day(2),21))).toMatchObject({status:'written',dayStatus:'gapped'});
            expect((await marker()).map(m=>m.day_start)).toEqual([day(3)]);
            expect(await settled(at(day(4),20))).toEqual([]);
            // An empty answer after a non-empty one is a Tesla failure: the record stays.
            expect(await store.writeDay('site',day(1),[],at(day(2),22),at(day(2),22))).toEqual({status:'empty'});
            expect((await pool.query('SELECT sample_count FROM "EnergyDayArchive" WHERE day_start=$1',[day(1)])).rows[0].sample_count).toBe(12);
            expect((await marker()).map(m=>m.day_start)).toEqual([day(3)]);
        });
        it('keeps a short outage day open for a gap-heal window after Tesla access comes back',async()=>{
            const at=(days:number)=>new Date(+end+days*86400000);
            await pool.query(`UPDATE "User" SET auth_restored_at=$1 WHERE id='owner'`,[at(20)]);
            expect((await store.writeDay('site',start,samplesAt(start,200),at(21),at(21))).dayStatus).toBe('open');
            expect((await store.writeDay('site',start,samplesAt(start,200),at(35),at(35))).dayStatus).toBe('gapped');
        });
        it('marks an ended short day open within the gap-heal window and gapped after it; a full day is complete',async()=>{
            const status=async()=>(await pool.query('SELECT status FROM "EnergyDayArchive"')).rows[0].status;
            const at=(days:number)=>new Date(+end+days*86400000);
            expect((await store.writeDay('site',start,samplesAt(start,200),at(1),at(1))).dayStatus).toBe('open');
            expect((await store.writeDay('site',start,samplesAt(start,200),at(15),at(15))).dayStatus).toBe('gapped');
            expect(await status()).toBe('gapped');
            const coverage=async()=>(await new CompactHistoryReader(store,'America/Chicago').getDailyCoverage('site',start,end,'America/Chicago'))[0];
            // Gapped: Tesla never had the missing samples, so planning treats the day as settled.
            expect(await coverage()).toMatchObject({count:200,archived:true});
            expect((await store.writeDay('site',start,samplesAt(start,288),at(16),at(16))).dayStatus).toBe('complete');
            expect(await coverage()).toMatchObject({count:288,archived:true});
        });
        it.each([
            ['fall-back',new Date('2026-11-01T05:00:00Z'),300,[{offset:0,tariffId:3,scheduleId:5},{offset:1020,tariffId:3,scheduleId:4},{offset:1320,tariffId:3,scheduleId:6}]],
            ['spring-forward',new Date('2026-03-08T06:00:00Z'),276,[{offset:0,tariffId:3,scheduleId:5},{offset:900,tariffId:3,scheduleId:4},{offset:1200,tariffId:3,scheduleId:6}]],
        ])('attributes the %s DST day by minutes from midnight',async(_,day,slots,segments)=>{
            await pool.query(`INSERT INTO "Site" VALUES ('tou','America/Chicago') ON CONFLICT DO NOTHING;
                INSERT INTO "Tariff" (id,site_id,name,updated) VALUES (3,'tou','TOU',now()) ON CONFLICT DO NOTHING;
                INSERT INTO "TariffSeason" VALUES (3,3,'All',1,1,12,31,.2,.04) ON CONFLICT DO NOTHING;
                INSERT INTO "TariffSchedule" VALUES (4,3,'Peak',.4,.04,0,6,16,21,0,0),(5,3,'Off',.1,.04,0,6,0,16,0,0),(6,3,'Late',.1,.04,0,6,21,24,0,0) ON CONFLICT DO NOTHING;`);
            const dayEnd=addDaysInSiteTimezone(day,1,'America/Chicago');
            const samples=samplesAt(day,slots,3,'tou');
            expect(await store.writeDay('tou',day,samples,dayEnd,dayEnd)).toMatchObject({status:'written',dayStatus:'complete',attributionComplete:true});
            const row=(await pool.query('SELECT expected_slots,public.day_attribution_of(attribution,attribution_id) AS attribution FROM "EnergyDayArchive" WHERE site_id=$1',['tou'])).rows[0];
            expect(row).toEqual({expected_slots:slots,attribution:{timelineRevision:'effective-tariff:3',segments}});
            const reader=new CompactHistoryReader(store,'America/Chicago');
            const rows=await reader.getRawEnergyData('tou',day,dayEnd);
            expect(rows).toHaveLength(slots);
            expect(rows.filter(r=>r.tariff_schedule_id===4)).toHaveLength(60);
            const result=await reader.getCycleAggregatesAndCoverage('tou',day,dayEnd,'America/Chicago');
            expect(result.coverage).toEqual([expect.objectContaining({count:slots,archived:true})]);
            expect(result.aggregates.map(a=>[a.tariff_schedule_id,a.load_power])).toEqual([[4,20*60],[5,20*(segments[1].offset/5)],[6,20*36]]);
        });
        it('ignores non-current tariff versions when deriving segments',async()=>{
            await pool.query(`INSERT INTO "Tariff" (id,site_id,name,updated,is_current) VALUES (9,'site','Old',now(),false) ON CONFLICT DO NOTHING`);
            try {
                await store.writeDay('site',start,samplesAt(start,10),fetched,jobOptions.now);
                expect((await pool.query('SELECT public.day_attribution_of(attribution,attribution_id) AS attribution FROM "EnergyDayArchive"')).rows[0].attribution.timelineRevision).toBe('effective-tariff:1');
            } finally {await pool.query('DELETE FROM "Tariff" WHERE id=9');}
        });
        it('never replaces stored SOC when the SOE request fails',async()=>{
            const {Importer}=await import('../importer');
            const {fetchDayForWrite}=await import('./compact-day-fetch');
            await store.writeDay('site',start,samplesAt(start,288),fetched,jobOptions.now);
            const before=(await pool.query('SELECT revision,latest_metadata FROM "EnergyDayArchive"')).rows[0];
            const client={getEnergyHistory:async()=>[{timestamp:start.toISOString(),solar_power:1,battery_power:0,grid_power:0,load_power:1}],
                getSoeHistory:async()=>{throw new Error('SOE unavailable');}};
            const site={id:'site',timezone:'America/Chicago',tariffs:[]} as unknown as Parameters<typeof fetchDayForWrite>[1];
            await expect(fetchDayForWrite(new Importer(client as never),site,start,jobOptions.now)).rejects.toThrow('SOE unavailable');
            expect((await pool.query('SELECT revision,latest_metadata FROM "EnergyDayArchive"')).rows[0]).toEqual(before);
            expect(before.latest_metadata.soc).toEqual({timestamp:+start+276*300000,value:63});
        });
        it('reads historical freshness and SOC from before a record\'s latest projection',async()=>{
            await store.writeDay('site',start,samplesAt(start,288),fetched,jobOptions.now);
            // The next day's first stored sample is at 00:05, after an as-of of midnight.
            await store.writeDay('site',end,samplesAt(end,100).slice(1),fetched,jobOptions.now);
            expect(await store.getLatestTimestamp('site',end)).toEqual(new Date(+end-300000));
            expect(await store.getLatestTimestamp('site',new Date(+start-1))).toBeNull();
            // SOC at 02:00 and later; a 02:30 cutoff must not skip the day for its later projection.
            expect(await store.getLatestBatterySoc('site',start,new Date(+start+30*300000))).toEqual({timestamp:new Date(+start+24*300000),value:42});
            expect(await store.getLatestBatterySoc('site',new Date(+start+25*300000),new Date(+start+30*300000))).toBeNull();
        });
    });
    describe('empty day records (Tesla answered a day with no samples)',()=>{
        const tz='America/Chicago',day=(n:number)=>addDaysInSiteTimezone(start,n,tz);
        const full=(d:Date,site='site')=>Array.from({length:288},(_,n)=>({site_id:site,timestamp:new Date(+d+n*300000),
            load_power:20,solar_power:3,grid_power:10,battery_power:-2,battery_soc:n%12===0?50:null}));
        const after=(d:Date,hours:number)=>new Date(+d+hours*3600000);
        const reader=()=>new CompactHistoryReader(store,tz);
        const emptyRow=(overrides:Record<string,unknown>={})=>({site_id:'site',day_start:start,day_end:end,revision:randomUUID(),format_version:2,
            sample_count:0,expected_slots:288,attribution_complete:false,metadata_version:3,status:'empty',fetched_at:now,...overrides});
        const insertRow=async(row:Record<string,unknown>)=>{
            const keys=Object.keys(row);
            await pool.query(`INSERT INTO "EnergyDayArchive" (${keys.join(',')}) VALUES (${keys.map((_,i)=>`$${i+1}`).join(',')})`,Object.values(row));
        };
        it('never takes the latest sample, SOC or freshness from an empty newest day',async()=>{
            await store.writeDay('site',day(0),full(day(0)),after(day(1),1),after(day(1),1));
            const asOf=after(day(1),12);
            expect(await store.writeDay('site',day(1),[],after(day(1),11),asOf)).toEqual({status:'checked-empty'});
            const last=new Date(+day(0)+287*300000);
            expect((await pool.query<{at:Date|null}>(`SELECT ${latestStoredSampleSql('$1')} AS at`,['site'])).rows[0].at).toEqual(last);
            expect(await store.getLatestTimestamp('site',asOf)).toEqual(last);
            expect((await store.getLatestEnergyData('site',asOf))?.timestamp).toEqual(last);
            expect(await store.getLatestBatterySoc('site',day(0),asOf)).toEqual({timestamp:new Date(+day(0)+276*300000),value:50});
            // Only empty records: no data, nothing latest.
            expect(await store.writeDay('other',day(1),[],after(day(1),11),asOf)).toEqual({status:'checked-empty'});
            expect(await store.hasData('other')).toBe(false);
            expect(await store.hasData('site')).toBe(true);
            expect((await pool.query<{at:Date|null}>(`SELECT ${latestStoredSampleSql('$1')} AS at`,['other'])).rows[0].at).toBeNull();
            expect(await store.getLatestTimestamp('other',asOf)).toBeNull();
            expect(await store.getLatestEnergyData('other',asOf)).toBeNull();
            expect(await store.getLatestBatterySoc('other',day(0),asOf)).toBeNull();
        });
        it('reads charts, billing and coverage over a span containing an empty day as checked, no data',async()=>{
            for(const n of [0,2]) await store.writeDay('site',day(n),full(day(n)),after(day(n+1),1),jobOptions.now);
            expect(await store.writeDay('site',day(1),[],after(day(2),1),jobOptions.now)).toEqual({status:'checked-empty'});
            const priced=(rows:ReturnType<typeof full>)=>rows.map(r=>({...r,tariff_id:1,tariff_schedule_id:2}));
            const expected=priced([...full(day(0)),...full(day(2))]);
            expect(await reader().getRawEnergyData('site',day(0),day(3))).toEqual(expected);
            expect((await store.readSnapshot('site',day(0),day(3))).days.map(d=>d.start)).toEqual([day(0),day(2)]);
            const whole=await reader().getCycleAggregatesAndCoverage('site',day(0),day(3),tz);
            expect(whole.coverage.map(c=>[c.localDayKey,c.count,c.archived])).toEqual([['2026-01-01',288,true],['2026-01-03',288,true]]);
            expect([...new Set(whole.aggregates.map(a=>+a.day))]).toEqual([+day(0),+day(2)]);
            // Partial windows take the detail path, which must skip the empty day too.
            const partial=await reader().getCycleAggregatesAndCoverage('site',after(day(1),6),after(day(2),6),tz);
            expect(partial.coverage.map(c=>[c.localDayKey,c.count])).toEqual([['2026-01-03',72]]);
            expect(await reader().getRawEnergyData('site',after(day(1),6),after(day(2),6))).toEqual(priced(full(day(2)).slice(0,72)));
            expect((await reader().getBucketedEnergyData('site',day(0),day(3))).length).toBeGreaterThan(0);
            expect((await EnergyRepo.countAlignedSamples([{siteId:'site',start:day(0),end:day(3)}],pool)).get('site')).toBe(576);
        });
        it('keeps the empty shape exact and every other record holding samples',async()=>{
            await insertRow(emptyRow());
            await expect(pool.query(`INSERT INTO "EnergyDaySummary" VALUES ('site',$1,(SELECT revision FROM "EnergyDayArchive"),1,2,0,0,0,0,0,0,0,0,1)`,[start]))
                .rejects.toThrow('An empty day record has no summaries');
            await pool.query('TRUNCATE "EnergyDayArchive" CASCADE');
            for(const overrides of [{payload:Buffer.from('x')},{checksum:'0'.repeat(64)},{codec:'brotli'},{axis:'grid'},{payload_checksum:'0'.repeat(64)},
                {sample_count:1},{expected_slots:287},{format_version:1},{metadata_version:2},{fetched_at:null},{attribution_complete:true},
                {attribution:JSON.stringify({timelineRevision:'x',segments:[]})},{status:'open'},{status:null}])
                await expect(insertRow(emptyRow(overrides))).rejects.toThrow(/violates (check|not-null) constraint/);
        });
    });
    describe('timezone changes (day records are keyed to the site timezone)',()=>{
        const utcDay=(iso:string)=>new Date(`${iso}T00:00:00Z`);
        const samples=(from:Date,count:number)=>Array.from({length:count},(_,n)=>({site_id:'moved',timestamp:new Date(+from+n*300000),
            load_power:20+n%7,solar_power:n%5,grid_power:(n%9)-4.5,battery_power:(n%3)-1,battery_soc:n%4===0?40+n/10:null}));
        const rows=async()=>(await pool.query(`SELECT day_start,day_end,sample_count,expected_slots,status,fetched_at,public.day_attribution_of(attribution,attribution_id) AS attribution,
            public.verify_compact_day_metadata(site_id,day_start,false) AS verified FROM "EnergyDayArchive" WHERE site_id='moved' AND status IS DISTINCT FROM 'empty' ORDER BY day_start`)).rows;
        const later=new Date('2026-12-01T00:00:00Z');
        beforeAll(async()=>{
            await pool.query(`INSERT INTO "Site" VALUES ('moved','UTC') ON CONFLICT DO NOTHING;
                INSERT INTO "Tariff" (id,site_id,name,updated) VALUES (9,'moved','TOU',now()) ON CONFLICT DO NOTHING;
                INSERT INTO "TariffSeason" VALUES (9,9,'All',1,1,12,31,.2,.04) ON CONFLICT DO NOTHING;
                INSERT INTO "TariffSchedule" VALUES (10,9,'Peak',.4,.04,0,6,16,21,0,0),(11,9,'Off',.1,.04,0,6,0,16,0,0),(12,9,'Late',.1,.04,0,6,21,24,0,0) ON CONFLICT DO NOTHING;`);
        });
        beforeEach(async()=>{await pool.query(`DELETE FROM "EnergyDayArchive" WHERE site_id='moved'`);await pool.query(`UPDATE "Site" SET timezone='UTC' WHERE id='moved'`);});
        it('keeps a reported timezone back while day records exist, instead of failing the site refresh',async()=>{
            const {UPSERT_SITE_SQL}=await import('../site-upsert-sql');
            await pool.query(`ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS name text, ADD COLUMN IF NOT EXISTS utility text, ADD COLUMN IF NOT EXISTS updated timestamptz,
                ADD COLUMN IF NOT EXISTS installed timestamptz, ADD COLUMN IF NOT EXISTS json jsonb,
                ADD COLUMN IF NOT EXISTS tesla_hardware_id text`);
            const upsert=async(timezone:string)=>(await pool.query(UPSERT_SITE_SQL,['moved','Moved','Utility',later,timezone,'{}',true])).rows[0].timezone;
            await store.writeDay('moved',utcDay('2026-10-31'),samples(utcDay('2026-10-31'),288),later,later);
            expect(await upsert('America/Chicago')).toBe('UTC');
            expect((await rows())).toHaveLength(1);
            // An empty record is a record too: the stored timezone stays.
            await pool.query(`DELETE FROM "EnergyDayArchive" WHERE site_id='moved'`);
            expect(await store.writeDay('moved',utcDay('2026-10-31'),[],later,later)).toEqual({status:'checked-empty'});
            expect(await upsert('America/Chicago')).toBe('UTC');
            // A direct change is refused by the trigger rather than dropping the only copy.
            await expect(pool.query(`UPDATE "Site" SET timezone='America/Chicago' WHERE id='moved'`)).rejects.toThrow('keyed to its current timezone');
            // With no day record the change goes through.
            await pool.query(`DELETE FROM "EnergyDayArchive" WHERE site_id='moved'`);
            expect(await upsert('America/Chicago')).toBe('America/Chicago');
        });
    });
    it('has no obsolete pruning flag and preserves populated days across schema reapplication',async()=>{
        await store.writeDay('site',start,daySamples(),fetched,jobOptions.now);
        const before=(await pool.query('SELECT * FROM "EnergyDayArchive"')).rows;
        expect(before[0]).not.toHaveProperty('raw_pruned');
        // Simulate the pre-cleanup column on a populated table; only this flag goes.
        await pool.query('ALTER TABLE "EnergyDayArchive" ADD COLUMN raw_pruned boolean NOT NULL DEFAULT true');
        await pool.query(readFileSync(new URL('../../../db-migrations/20261027180001_drop_legacy_day_record_state.sql',import.meta.url),'utf8'));
        // That older migration restores the pre-archive row check; later migrations replace it again.
        await pool.query(archiveR2Sql);
        await pool.query(footprintSql);
        expect((await pool.query('SELECT * FROM "EnergyDayArchive"')).rows).toEqual(before);
        expect(await new CompactHistoryReader(store,'America/Chicago').getRawEnergyData('site',start,end)).toEqual(daySamples());
        expect((await store.readScalarSnapshot('site',start,end,{billing:true,coverage:true})).coverage[0].count).toBe(288);
    });
    it.each(['format_version','metadata_version'])('refuses schema cleanup when legacy %s records remain',async(column)=>{
        await store.writeDay('site',start,daySamples(),fetched,jobOptions.now);
        const client=await pool.connect();
        try {
            await client.query('BEGIN');
            // Loosen only the version constraint to model a pre-cleanup legacy row.
            await client.query(`ALTER TABLE "EnergyDayArchive" DROP CONSTRAINT "EnergyDayArchive_${column}_check",
                DROP CONSTRAINT "EnergyDayArchive_v2_record_check", DROP CONSTRAINT "EnergyDayArchive_attribution_check"`);
            await client.query(`UPDATE "EnergyDayArchive" SET ${column}=1`);
            await expect(client.query(readFileSync(new URL('../../../db-migrations/20261027180001_drop_legacy_day_record_state.sql',import.meta.url),'utf8')))
                .rejects.toThrow('Legacy energy day records remain');
        } finally { await client.query('ROLLBACK');client.release(); }
    });
    it('restricts both tables and function execution to service access'    , async () => {
        for (const table of ['EnergyDayArchive','EnergyDaySummary']) {
            const result = await pool.query(`SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass`, [`"${table}"`]);
            expect(result.rows[0].relrowsecurity).toBe(true);
            const grants = await pool.query(`SELECT has_table_privilege('anon',$1,'SELECT') AS anon,
                has_table_privilege('authenticated',$1,'SELECT') AS authenticated,
                has_table_privilege('service_role',$1,'SELECT,INSERT,UPDATE,DELETE') AS service`, [`"${table}"`]);
            expect(grants.rows[0]).toEqual({ anon:false, authenticated:false, service:true });
        }
        for(const signature of ['public.verify_compact_latest_metadata(text,timestamptz)','public.verify_compact_day_metadata(text,timestamptz,boolean)',
            'public.verify_compact_day_range(text,timestamptz,timestamptz)']) {
            const grants=await pool.query(`SELECT has_function_privilege('anon',$1,'EXECUTE') AS anon,has_function_privilege('authenticated',$1,'EXECUTE') AS authenticated,has_function_privilege('service_role',$1,'EXECUTE') AS service`,[signature]);
            expect(grants.rows[0]).toEqual({anon:false,authenticated:false,service:true});
        }
    });
    describe('day record v2 schema',()=>{
        const segments=[{offset:0,tariffId:1,scheduleId:2},{offset:480,tariffId:1,scheduleId:null}];
        const samples=[0,1,2,100,101].map(i=>({site_id:'site',timestamp:new Date(+start+i*300000),load_power:20+i,solar_power:3,grid_power:i%2?-5:10,battery_power:-2,battery_soc:i%2?50:null}));
        const insertV2=async(overrides:Record<string,unknown>={},attribution:DayAttribution={timelineRevision:'current-tariff:1',segments})=>{
            const archive=encodeDaySamples(samples,start,end,'brotli');
            const meta=buildDayMetadataV3(samples,attribution,start,end);
            const row={site_id:'site',day_start:start,day_end:end,revision:randomUUID(),format_version:2,codec:archive.codec,axis:archive.axis,checksum:archive.sha256,
                payload:archive.data,sample_count:meta.sampleCount,expected_slots:archive.expectedSlots,attribution_complete:meta.attributionComplete,
                first_timestamp:meta.first,last_timestamp:meta.last,max_interior_gap_ms:meta.maxInteriorGapMs,metadata_checksum:meta.checksum,metadata_version:3,
                attribution:JSON.stringify(meta.attribution),status:'open',fetched_at:now,...overrides};
            const keys=Object.keys(row);
            await pool.query(`INSERT INTO "EnergyDayArchive" (${keys.join(',')}) VALUES (${keys.map((_,i)=>`$${i+1}`).join(',')})`,Object.values(row));
            for(const s of meta.summaries) await pool.query(`INSERT INTO "EnergyDaySummary" VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                ['site',start,row.revision,s.tariff_id,s.tariff_schedule_id,s.load_power,s.solar_power,s.grid_power,s.battery_power,
                    s.sample_import_wh,s.sample_export_wh,s.sample_charge_wh,s.sample_discharge_wh,s.sample_count]);
            return meta;
        };
        const verify=(billing=false)=>pool.query<{ok:boolean}>('SELECT public.verify_compact_day_metadata($1,$2,$3) AS ok',['site',start,billing]);
        it('verifies the v3 digest, attribution included, inside PostgreSQL',async()=>{
            const meta=await insertV2();
            expect(meta.attributionComplete).toBe(false);
            expect((await verify()).rows[0].ok).toBe(true);
            await expect(verify(true)).rejects.toThrow('Incomplete tariff attribution');
            for(const tamper of [`jsonb_set(attribution,'{segments,1,offset}','485')`,`jsonb_set(attribution,'{segments,1,scheduleId}','2')`,
                `jsonb_set(attribution,'{timelineRevision}','"current-tariff:9"')`,`jsonb_set(attribution,'{segments}',(attribution->'segments')-1)`]) {
                await pool.query(`UPDATE "EnergyDayArchive" SET attribution=${tamper}`);
                await expect(verify()).rejects.toThrow('Day metadata mismatch');
                await pool.query(`UPDATE "EnergyDayArchive" SET attribution=$1`,[JSON.stringify(meta.attribution)]);
                expect((await verify()).rows[0].ok).toBe(true);
            }
        });
        // The set-based range check must reach the per-day function's verdict on every record.
        const settle=(query:Promise<{rows:{ok:boolean}[]}>)=>query.then(r=>r.rows[0].ok,(error:Error)=>error.message);
        const agree=async()=>{
            const perDay=await settle(verify());
            expect(await settle(pool.query<{ok:boolean}>('SELECT public.verify_compact_day_range($1,$2,$3) AS ok',['site',start,end]))).toBe(perDay);
            return perDay;
        };
        it('verifies a range set-based with the per-day verdict on valid and corrupted records',async()=>{
            await insertV2();
            expect(await agree()).toBe(true);
            for(const corrupt of [
                `UPDATE "EnergyDayArchive" SET attribution=jsonb_set(attribution,'{segments,1,offset}','485')`,
                `UPDATE "EnergyDayArchive" SET attribution=jsonb_set(attribution,'{segments,1,scheduleId}','2')`,
                `UPDATE "EnergyDayArchive" SET attribution=jsonb_set(attribution,'{timelineRevision}','"current-tariff:9"')`,
                `UPDATE "EnergyDayArchive" SET attribution=jsonb_set(attribution,'{segments}',(attribution->'segments')-1)`,
                `UPDATE "EnergyDayArchive" SET first_timestamp=first_timestamp+interval '5 minutes'`,
                `UPDATE "EnergyDayArchive" SET last_timestamp=last_timestamp-interval '5 minutes'`,
                `UPDATE "EnergyDayArchive" SET max_interior_gap_ms=max_interior_gap_ms+1`,
                `UPDATE "EnergyDayArchive" SET attribution_complete=NOT attribution_complete`,
                `UPDATE "EnergyDayArchive" SET metadata_checksum=repeat('0',64),metadata_checksum_bin=decode(repeat('0',64),'hex')`,
                `UPDATE "EnergyDaySummary" SET load_power=load_power+1 WHERE tariff_schedule_id=2`,
                `UPDATE "EnergyDaySummary" SET sample_import_wh=sample_import_wh+1 WHERE tariff_schedule_id IS NULL`,
                `UPDATE "EnergyDaySummary" SET sample_count=sample_count+1 WHERE tariff_schedule_id=2`,
                `DELETE FROM "EnergyDaySummary" WHERE tariff_schedule_id IS NULL`,
                `DELETE FROM "EnergyDaySummary"`,
            ]) {
                await pool.query('TRUNCATE "EnergyDayArchive" CASCADE');
                await insertV2();
                await pool.query(corrupt);
                expect(await agree(),corrupt).toBe('Day metadata mismatch');
            }
        });
        it('fails a range on any one corrupted day and passes ranges without it',async()=>{
            const tz='America/Chicago',day=(n:number)=>addDaysInSiteTimezone(start,n,tz);
            const samplesOf=(d:Date)=>Array.from({length:288},(_,n)=>({site_id:'site',timestamp:new Date(+d+n*300000),tariff_id:1,tariff_schedule_id:2,
                load_power:20,solar_power:3,grid_power:10,battery_power:-2,battery_soc:null}));
            for(const n of [0,1,2]) await store.writeDay('site',day(n),samplesOf(day(n)),new Date('2026-01-09T12:00:00Z'),new Date('2026-01-10T12:00:00Z'));
            const range=(from:Date,until:Date)=>settle(pool.query<{ok:boolean}>('SELECT public.verify_compact_day_range($1,$2,$3) AS ok',['site',from,until]));
            expect(await range(day(0),day(3))).toBe(true);
            await pool.query(`UPDATE "EnergyDaySummary" SET grid_power=grid_power+1 WHERE day_start=$1`,[day(1)]);
            expect(await range(day(0),day(3))).toBe('Day metadata mismatch');
            for(const mode of [{billing:true,coverage:true},{billing:false,coverage:true},{billing:true,coverage:false}])
                await expect(store.readScalarSnapshot('site',day(0),day(3),mode)).rejects.toThrow('Day metadata mismatch');
            expect(await range(day(0),day(1))).toBe(true);
            expect(await range(day(2),day(3))).toBe(true);
            // A day only partly inside the window is read in detail, not verified as a whole day.
            expect(await range(new Date(+day(1)+3600000),day(3))).toBe(true);
        });
        it('checks billing attribution only for billing reads',async()=>{
            const meta=await insertV2();
            expect(meta.attributionComplete).toBe(false);
            expect((await store.readScalarSnapshot('site',start,end,{billing:true,coverage:true})).attributionComplete).toBe(false);
            expect((await store.readScalarSnapshot('site',start,end,{billing:true,coverage:false})).attributionComplete).toBe(false);
            const coverageOnly=await store.readScalarSnapshot('site',start,end,{billing:false,coverage:true});
            expect(coverageOnly.attributionComplete).toBeUndefined();
            expect(coverageOnly.coverage.map(c=>c.count)).toEqual([5]);
            const reader=new CompactHistoryReader(store,'America/Chicago');
            await expect(reader.getCycleAggregates('site',start,end)).rejects.toThrow(/attribution/i);
            expect((await reader.getDailyCoverage('site',start,end,'America/Chicago')).map(c=>c.count)).toEqual([5]);
        });
        it('passes billing verification for a fully attributed v2 day',async()=>{
            await insertV2({},{timelineRevision:'current-tariff:1',segments:[{offset:0,tariffId:1,scheduleId:2}]});
            expect((await verify(true)).rows[0].ok).toBe(true);
        });
        it.each([
            ['an unknown status',{status:'stale'}],
            ['complete while short of slots',{status:'complete'}],
            ['a v2 record without status',{status:null}],
            ['a v2 record without fetched_at',{fetched_at:null}],
            ['a v2 record on metadata 2',{metadata_version:2}],
            ['metadata 3 without attribution',{attribution:null}],
            ['an attribution without segments',{attribution:JSON.stringify({timelineRevision:'x'})}],
            ['format 1',{format_version:1}],
            ['format 3',{format_version:3}],
        ])('rejects %s',async(_,overrides)=>{
            await expect(insertV2(overrides)).rejects.toThrow(/violates check constraint/);
        });
    });
    describe('readSolarDays (solar history for the phone)',()=>{
        const tz='America/Chicago',day=(n:number)=>addDaysInSiteTimezone(start,n,tz);
        const t0=new Date('2026-01-09T12:00:00Z'),t1=new Date(+t0+3600000),t2=new Date(+t0+7200000);
        const slotSamples=(d:Date,count:number,solar:(n:number)=>number=n=>n%7+0.25)=>Array.from({length:count},(_,n)=>({site_id:'site',timestamp:new Date(+d+n*300000),
            tariff_id:1,tariff_schedule_id:2,load_power:20,solar_power:solar(n),grid_power:10,battery_power:-2,battery_soc:null}));
        const read=(from:Date,until:Date,changedSince:Date|null,limit=10)=>store.readSolarDays('site',from,until,changedSince,limit);
        const starts=(rows:{dayStart:Date}[])=>rows.map(r=>+r.dayStart);
        it('returns the days fetched strictly after changedSince, oldest day first, and every day for null',async()=>{
            await store.writeDay('site',day(2),slotSamples(day(2),288),t2,jobOptions.now);
            await store.writeDay('site',day(0),slotSamples(day(0),288),t0,jobOptions.now);
            await store.writeDay('site',day(1),slotSamples(day(1),288),t1,jobOptions.now);
            expect(starts(await read(day(0),day(5),null))).toEqual([day(0),day(1),day(2)].map(Number));
            // Equal fetched_at is excluded, as are older ones: the watermark is strict.
            expect(starts(await read(day(0),day(5),t1))).toEqual([+day(2)]);
            expect(await read(day(0),day(5),t2)).toEqual([]);
            expect(starts(await read(day(0),day(5),new Date(+t0-1)))).toEqual([day(0),day(1),day(2)].map(Number));
        });
        it('returns each day with its status, fetch time, expected slots and solar samples',async()=>{
            const samples=slotSamples(day(0),288,n=>n);
            await store.writeDay('site',day(0),samples,t0,jobOptions.now);
            const [row]=await read(day(0),day(1),null);
            expect(row).toMatchObject({dayStart:day(0),status:'complete',fetchedAt:t0,expectedSlots:288});
            expect(row.samples).toEqual(samples.map(s=>({timestamp:s.timestamp,solarWh:s.solar_power})));
        });
        it('caps the read at limit days, from the oldest',async()=>{
            for(const n of [0,1,2]) await store.writeDay('site',day(n),slotSamples(day(n),288),t0,jobOptions.now);
            expect(starts(await read(day(0),day(5),null,2))).toEqual([day(0),day(1)].map(Number));
        });
        it('skips rows without a status, which are not day records',async()=>{
            await store.writeDay('site',day(0),slotSamples(day(0),288),t0,jobOptions.now);
            await store.writeDay('site',day(1),slotSamples(day(1),288),t0,jobOptions.now);
            // The schema forbids a status-less v2 record; drop its check only for this row, then restore it as it was.
            const [{def}]=(await pool.query<{def:string}>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
                WHERE conrelid='"EnergyDayArchive"'::regclass AND conname='EnergyDayArchive_v2_record_check'`)).rows;
            await pool.query('ALTER TABLE "EnergyDayArchive" DROP CONSTRAINT "EnergyDayArchive_v2_record_check"');
            try {
                await pool.query('UPDATE "EnergyDayArchive" SET status=NULL WHERE day_start=$1',[day(0)]);
                expect(starts(await read(day(0),day(5),null))).toEqual([+day(1)]);
            } finally {
                await pool.query("UPDATE \"EnergyDayArchive\" SET status='complete' WHERE status IS NULL");
                await pool.query(`ALTER TABLE "EnergyDayArchive" ADD CONSTRAINT "EnergyDayArchive_v2_record_check" ${def}`);
            }
        });
        it('returns an empty day as no samples with its expected slots',async()=>{
            expect(await store.writeDay('site',day(0),[],t0,jobOptions.now)).toEqual({status:'checked-empty'});
            expect(await read(day(0),day(1),null)).toEqual([{dayStart:day(0),status:'empty',fetchedAt:t0,expectedSlots:288,samples:[]}]);
        });
        it('round-trips a fall-back day as 300 slots',async()=>{
            const fall=parseSiteLocalDateToMidnight('2026-11-01',tz),next=addDaysInSiteTimezone(fall,1,tz);
            const samples=slotSamples(fall,300,n=>n%5+0.5);
            expect(await store.writeDay('site',fall,samples,new Date('2026-11-02T06:00:00Z'),new Date('2026-11-02T12:00:00Z')))
                .toMatchObject({status:'written',dayStatus:'complete'});
            const [row]=await read(fall,next,null);
            expect(row).toMatchObject({expectedSlots:300,status:'complete'});
            expect(row.samples).toEqual(samples.map(s=>({timestamp:s.timestamp,solarWh:s.solar_power})));
        });
        it('pages stably: two pages from the day after the first equal one unpaged read for a fixed changedSince',async()=>{
            for(const n of [0,1,2,3,4]) await store.writeDay('site',day(n),slotSamples(day(n),288),t0,jobOptions.now);
            const since=new Date('2026-01-01T00:00:00Z');
            const unpaged=await read(day(0),day(5),since,10);
            const first=await read(day(0),day(5),since,2);
            const second=await read(addDaysInSiteTimezone(first.at(-1)!.dayStart,1,tz),day(5),since,10);
            expect([...first,...second]).toEqual(unpaged);
            expect(starts(unpaged)).toEqual([0,1,2,3,4].map(n=>+day(n)));
        });
    });
    describe('archived day payloads (R2 pointers)',()=>{
        const tz='America/Chicago',day=(n:number)=>addDaysInSiteTimezone(start,n,tz);
        const t0=new Date('2026-01-09T12:00:00Z');
        const slots=(d:Date,solar:number)=>Array.from({length:288},(_,n)=>({site_id:'site',timestamp:new Date(+d+n*300000),tariff_id:1,tariff_schedule_id:2,
            load_power:20+n%5,solar_power:solar+n%7,grid_power:10,battery_power:-2,battery_soc:n%12===0?50:null}));
        const prefix='site/2026/01.bin';
        /** Moves the stored payload of the given days into one packed object and points the rows at it. */
        async function archive(objects:MemoryObjectStore,days:Date[],key=prefix){
            const rows=(await pool.query<{day_start:Date;payload:Buffer;payload_checksum:string}>(
                'SELECT day_start,payload,payload_checksum FROM "EnergyDayArchive" WHERE day_start=ANY($1::timestamptz[]) ORDER BY day_start',[days])).rows;
            const {body,entries}=packArchiveObject(rows.map(r=>({dayStart:new Date(r.day_start),payload:r.payload,payloadChecksum:r.payload_checksum})));
            await objects.put(key,body);
            for(const e of entries)await pool.query(`UPDATE "EnergyDayArchive" SET payload=NULL,archive_bucket=$1,archive_object=$2,archive_offset=$3,archive_length=$4 WHERE day_start=$5`,
                [objects.bucket,key,e.offset,e.length,e.dayStart]);
        }
        const seed=async()=>{for(const n of [0,1,2])await store.writeDay('site',day(n),slots(day(n),n+1),t0,jobOptions.now);};
        const storeWith=(o:MemoryObjectStore|null)=>new CompactHistoryStore(pool,15000,undefined,o);
        it('reads an archived day identically to its Postgres original',async()=>{
            await seed();
            const reader=new CompactHistoryReader(store,tz);
            const before={raw:await reader.getRawEnergyData('site',day(0),day(3)),solar:await store.readSolarDays('site',day(0),day(3),null,10),
                energy:await store.readEnergyDays('site',day(0),day(3),null,10),snap:await store.readSnapshot('site',day(0),day(3))};
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(0),day(1),day(2)]);
            expect((await pool.query('SELECT count(*)::int AS n FROM "EnergyDayArchive" WHERE payload IS NULL')).rows[0].n).toBe(3);
            const archived=storeWith(objects),areader=new CompactHistoryReader(archived,tz);
            expect(await areader.getRawEnergyData('site',day(0),day(3))).toEqual(before.raw);
            expect(await archived.readSolarDays('site',day(0),day(3),null,10)).toEqual(before.solar);
            expect(await archived.readEnergyDays('site',day(0),day(3),null,10)).toEqual(before.energy);
            expect(await archived.readSnapshot('site',day(0),day(3))).toEqual(before.snap);
        });
        it('reads an archived day through the partial-window snapshot paths and the latest fallbacks',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            const mid=new Date(+day(1)+3600000*5);
            const before={agg:await store.readAggregateSnapshot('site',mid,day(3)),
                scalar:await store.readScalarSnapshot('site',mid,day(3),{billing:true,coverage:true}),
                energy:await store.getLatestEnergyData('site',mid),soc:await store.getLatestBatterySoc('site',day(1),mid),ts:await store.getLatestTimestamp('site',mid)};
            await archive(objects,[day(0),day(1),day(2)]);
            const archived=storeWith(objects);
            expect(await archived.readAggregateSnapshot('site',mid,day(3))).toEqual(before.agg);
            expect(await archived.readScalarSnapshot('site',mid,day(3),{billing:true,coverage:true})).toEqual(before.scalar);
            expect(await archived.getLatestEnergyData('site',mid)).toEqual(before.energy);
            expect(await archived.getLatestBatterySoc('site',day(1),mid)).toEqual(before.soc);
            expect(await archived.getLatestTimestamp('site',mid)).toEqual(before.ts);
        });
        it('reports where an archived read spent its time in the stats it is given',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(1)]);
            const stats=newHistoryReadStats();
            await storeWith(objects).readEnergyDays('site',day(0),day(3),null,10,stats);
            expect(stats.r2Days).toBe(1);
            expect(stats.r2Requests).toBe(1);
            expect(stats.r2Bytes).toBeGreaterThan(0);
            for(const ms of [stats.dbMs,stats.r2Ms,stats.decodeMs])expect(ms).toBeGreaterThan(0);
        });
        it('never returns an archived day as empty',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(1)]);
            const rows=await storeWith(objects).readEnergyDays('site',day(0),day(3),null,10);
            expect(rows.map(r=>r.samples.length)).toEqual([288,288,288]);
            await expect(storeWith(null).readEnergyDays('site',day(0),day(3),null,10)).rejects.toBeInstanceOf(ArchiveReadError);
            objects.failNext('getRange',new Error('r2 down'));
            await expect(storeWith(objects).readEnergyDays('site',day(0),day(3),null,10)).rejects.toThrow();
        });
        it('lets the newest payload-decoded day answer a latest read without verifying the older day',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            const mid=new Date(+day(1)+3600000*5);
            const expected={energy:await store.getLatestEnergyData('site',mid),ts:await store.getLatestTimestamp('site',mid)};
            await archive(objects,[day(0),day(1)]);
            // Corrupt the older day's digests and drop its object: reading it would throw.
            await pool.query(`UPDATE "EnergyDayArchive" SET latest_checksum=repeat('0',64),latest_checksum_bin=decode(repeat('0',64),'hex'),
                metadata_checksum=repeat('0',64),metadata_checksum_bin=decode(repeat('0',64),'hex') WHERE day_start=$1`,[day(0)]);
            await pool.query(`UPDATE "EnergyDayArchive" SET archive_object='missing' WHERE day_start=$1`,[day(0)]);
            const calls:string[]=[];
            const real=objects.getRange.bind(objects);
            objects.getRange=async(k,o,l)=>{calls.push(`${k}@${o}`);return real(k,o,l);};
            const archived=storeWith(objects);
            expect(await archived.getLatestEnergyData('site',mid)).toEqual(expected.energy);
            expect(await archived.getLatestTimestamp('site',mid)).toEqual(expected.ts);
            expect(calls).toHaveLength(2);
        });
        const pointerOf=async()=>(await pool.query('SELECT day_start,revision,payload IS NULL AS inline_null,payload_checksum,archive_bucket,archive_object,archive_offset,archive_length FROM "EnergyDayArchive" ORDER BY day_start')).rows;
        const tombstones=async()=>(await pool.query('SELECT bucket,object_key FROM "ArchiveObjectTombstone"')).rows;
        /** The seeded tariff with its day split in two schedules, so a re-attribution produces different summary rows. */
        const splitTariff=async():Promise<Tariff>=>{
            await pool.query(`INSERT INTO "TariffSchedule" VALUES (8,1,'Evening',.5,.05,0,6,12,24,0,0) ON CONFLICT DO NOTHING`);
            const sched=(id:number,name:string,from:number,to:number)=>({id,season_id:1,name,buy_rate:.3,sell_rate:.04,from_day_of_week:0,to_day_of_week:6,from_hour:from,to_hour:to,from_minute:0,to_minute:0});
            const season={id:1,tariff_id:1,name:'All',from_month:1,from_day:1,to_month:12,to_day:31,buy_rate:.3,sell_rate:.04,
                schedules:[sched(2,'Standard',0,12),sched(8,'Evening',12,24)]};
            return {id:1,site_id:'site',updated:new Date(),name:'Utility',seasons:[season]};
        };
        const reattribute=async(s:CompactHistoryStore,tariffs:Tariff[])=>s.reattributeArchiveChunk({siteId:'site',timezone:tz,now:jobOptions.now,checkpoint:async()=>true,
            candidates:[0,1,2].map(n=>({dayStart:day(n),dayEnd:day(n+1),tariffs}))});
        const summariesOf=async()=>(await pool.query('SELECT day_start,tariff_id,tariff_schedule_id,sample_count FROM "EnergyDaySummary" ORDER BY day_start,tariff_id,tariff_schedule_id')).rows;
        it('re-attributes an archived day without moving its bytes back',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(0),day(1),day(2)]);
            const before=await pointerOf(),summariesBefore=await summariesOf();
            const archived=storeWith(objects);
            expect(await reattribute(archived,[await splitTariff()])).toEqual({status:'committed',rewrittenDays:3});
            const after=await pointerOf();
            expect(after).toHaveLength(3);
            after.forEach((row,i)=>{
                expect(row.inline_null).toBe(true);
                expect({...row,revision:null}).toEqual({...before[i],revision:null});
                expect(row.revision).not.toBe(before[i].revision);
            });
            const summariesAfter=await summariesOf();
            expect(summariesAfter).not.toEqual(summariesBefore);
            expect(new Set(summariesAfter.map(r=>r.tariff_schedule_id))).toEqual(new Set([2,8]));
            expect(await tombstones()).toEqual([]);
            // The day still reads from its pointer.
            expect((await new CompactHistoryReader(archived,tz).getRawEnergyData('site',day(0),day(1)))).toHaveLength(288);
        });
        it('an identical refetch of an archived day keeps its revision',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(0)]);
            const before=await pointerOf();
            const newer=new Date(+t0+60000);
            expect(await storeWith(objects).writeDay('site',day(0),slots(day(0),1),newer,jobOptions.now))
                .toMatchObject({status:'unchanged',revision:before[0].revision});
            const rows=await pointerOf();
            expect(rows[0]).toEqual(before[0]);
            expect((await pool.query('SELECT fetched_at FROM "EnergyDayArchive" WHERE day_start=$1',[day(0)])).rows[0].fetched_at).toEqual(newer);
            expect(await tombstones()).toEqual([]);
        });
        it('serves empty checks and finality-only writes of old days on the next read, with no cache to invalidate',async()=>{
            await seed();
            const settledNow=new Date(+day(0)+40*86400000);
            vi.mocked(revalidateTag).mockClear();
            // A newer identical fetch of an old day: revision kept, fetched_at moves.
            const refetchedAt=new Date(+t0+60000);
            expect(await store.writeDay('site',day(0),slots(day(0),1),refetchedAt,settledNow)).toMatchObject({status:'unchanged'});
            // An empty answer for an old day with nothing stored.
            expect(await store.writeDay('site',day(5),[],refetchedAt,settledNow)).toMatchObject({status:'checked-empty'});
            expect(vi.mocked(revalidateTag)).not.toHaveBeenCalled();
            const days=await store.readEnergyDays('site',day(0),day(6),null,10);
            expect(days.find(d=>+d.dayStart===+day(0))?.fetchedAt).toEqual(refetchedAt);
            expect(days.find(d=>+d.dayStart===+day(5))).toMatchObject({status:'empty',samples:[]});
        });
        it('an identical refetch repairs an archived day whose object is lost',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(0)]);
            await objects.delete(prefix);
            const repaired=storeWith(objects);
            expect(await repaired.writeDay('site',day(0),slots(day(0),1),new Date(+t0+60000),jobOptions.now))
                .toMatchObject({status:'written'});
            const row=(await pool.query('SELECT payload IS NOT NULL AS inline,archive_object FROM "EnergyDayArchive" WHERE day_start=$1',[day(0)])).rows[0];
            expect(row).toEqual({inline:true,archive_object:null});
            const days=await repaired.readEnergyDays('site',day(0),day(1),null,5);
            expect(days[0].samples).toHaveLength(288);
        });
        it('a refetch with identical samples but changed attribution keeps the archived pointer',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(0)]);
            const before=await pointerOf(),summariesBefore=await summariesOf();
            await pool.query(`INSERT INTO "TariffSchedule" VALUES (8,1,'Evening',.5,.05,0,6,12,24,0,0) ON CONFLICT DO NOTHING`);
            await pool.query('UPDATE "TariffSchedule" SET to_hour=12 WHERE id=2');
            const result=await storeWith(objects).writeDay('site',day(0),slots(day(0),1),new Date(+t0+60000),jobOptions.now);
            expect(result).toMatchObject({status:'written'});
            expect(result.revision).not.toBe(before[0].revision);
            const after=await pointerOf();
            expect(after[0].inline_null).toBe(true);
            expect({...after[0],revision:null}).toEqual({...before[0],revision:null});
            expect(await summariesOf()).not.toEqual(summariesBefore);
            expect(await tombstones()).toEqual([]);
            expect(await new CompactHistoryReader(storeWith(objects),tz).getRawEnergyData('site',day(0),day(1))).toHaveLength(288);
        });
        it('re-attribution clears the pointer and keeps the payload inline when the re-encoded bytes differ',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            // Store the day gzip-encoded: re-attribution re-encodes with brotli, so its bytes differ from the archived ones.
            const gz=encodeDaySamples(slots(day(0),1).map(toSample),day(0),day(1),'gzip');
            await pool.query(`UPDATE "EnergyDayArchive" SET payload=$2,codec=$3,checksum=$4,checksum_bin=decode($4,'hex'),
                payload_checksum=$5,payload_checksum_bin=decode($5,'hex') WHERE day_start=$1`,
                [day(0),gz.data,gz.codec,gz.sha256,createHash('sha256').update(gz.data).digest('hex')]);
            await archive(objects,[day(0)]);
            const archived=storeWith(objects);
            expect(await archived.reattributeArchiveChunk({siteId:'site',timezone:tz,now:jobOptions.now,checkpoint:async()=>true,
                candidates:[{dayStart:day(0),dayEnd:day(1),tariffs:[await splitTariff()]}]})).toEqual({status:'committed',rewrittenDays:1});
            const row=(await pool.query('SELECT payload IS NOT NULL AS inline,archive_bucket,archive_object,archive_offset,archive_length FROM "EnergyDayArchive" WHERE day_start=$1',[day(0)])).rows[0];
            expect(row).toEqual({inline:true,archive_bucket:null,archive_object:null,archive_offset:null,archive_length:null});
            expect(await tombstones()).toEqual([{bucket:'test-bucket',object_key:prefix}]);
            expect(await new CompactHistoryReader(storeWith(objects),tz).getRawEnergyData('site',day(0),day(1))).toHaveLength(288);
        });
        it('a changed refetch of an archived day stores the payload in Postgres and drops the pointer',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(0)]);
            const before=await pointerOf();
            const result=await storeWith(objects).writeDay('site',day(0),slots(day(0),50),new Date(+t0+60000),jobOptions.now);
            expect(result).toMatchObject({status:'written'});
            expect(result.revision).not.toBe(before[0].revision);
            const row=(await pool.query('SELECT payload IS NOT NULL AS inline,archive_bucket,archive_object,archive_offset,archive_length FROM "EnergyDayArchive" WHERE day_start=$1',[day(0)])).rows[0];
            expect(row).toEqual({inline:true,archive_bucket:null,archive_object:null,archive_offset:null,archive_length:null});
            // It was the last reference to the object.
            expect(await tombstones()).toEqual([{bucket:'test-bucket',object_key:prefix}]);
        });
        /** Every read a client can make of the three seeded days. */
        const reads=async(s:CompactHistoryStore)=>{
            const mid=new Date(+day(1)+3600000*5),reader=new CompactHistoryReader(s,tz);
            return {raw:await reader.getRawEnergyData('site',day(0),day(3)),snap:await s.readSnapshot('site',day(0),day(3)),
                agg:await s.readAggregateSnapshot('site',mid,day(3)),aggWhole:await s.readAggregateSnapshot('site',day(0),day(3)),
                scalar:await s.readScalarSnapshot('site',day(0),day(3),{billing:true,coverage:true}),
                partial:await s.readScalarSnapshot('site',mid,day(3),{billing:true,coverage:true}),
                energy:await s.readEnergyDays('site',day(0),day(3),null,10),solar:await s.readSolarDays('site',day(0),day(3),null,10),
                versions:await s.getDayVersions('site',day(0),day(3),jobOptions.now),
                latestMid:await s.getLatestEnergyData('site',mid),latestNow:await s.getLatestEnergyData('site',jobOptions.now),
                socMid:await s.getLatestBatterySoc('site',day(1),mid),socNow:await s.getLatestBatterySoc('site',day(0),jobOptions.now),
                tsMid:await s.getLatestTimestamp('site',mid),tsNow:await s.getLatestTimestamp('site',jobOptions.now)};
        };
        describe('binary checksums on the compatibility schema',()=>{
            /** Per day: which bytea twins are set, and whether every set twin is its hex column's bytes. */
            const twins=async()=>(await pool.query(`SELECT day_start,checksum_bin IS NOT NULL AS checksum,payload_checksum_bin IS NOT NULL AS payload,
                metadata_checksum_bin IS NOT NULL AS metadata,latest_checksum_bin IS NOT NULL AS latest,
                (checksum_bin IS NOT DISTINCT FROM decode(checksum,'hex') AND payload_checksum_bin IS NOT DISTINCT FROM decode(payload_checksum,'hex')
                    AND metadata_checksum_bin IS NOT DISTINCT FROM decode(metadata_checksum,'hex')
                    AND latest_checksum_bin IS NOT DISTINCT FROM decode(latest_checksum,'hex')) AS same
                FROM "EnergyDayArchive" ORDER BY day_start`)).rows;
            const allTwins={checksum:true,payload:true,metadata:true,latest:true,same:true};
            const stored=async()=>(await pool.query(`SELECT checksum,payload_checksum,metadata_checksum,latest_checksum FROM "EnergyDayArchive" ORDER BY day_start`)).rows;
            it('writes every checksum in both forms, and drops the latest twin with its projection when a day is archived',async()=>{
                await seed();
                expect(await twins()).toEqual([0,1,2].map(n=>({day_start:day(n),...allTwins})));
                const objects=new MemoryObjectStore('test-bucket'),archived=storeWith(objects);
                const rows=await archived.readMonthForArchive('site',day(0),day(2));
                const {body,entries}=packArchiveObject(rows.map(r=>({dayStart:r.dayStart,payload:r.payload,payloadChecksum:r.payloadChecksum})));
                await objects.put(prefix,body);
                await archived.attachArchivePointers('site',entries.map((e,i)=>({dayStart:e.dayStart,revision:rows[i].revision,
                    pointer:{bucket:objects.bucket,object:prefix,offset:e.offset,length:e.length}})));
                expect(await twins()).toEqual([{day_start:day(0),...allTwins,latest:false},{day_start:day(1),...allTwins,latest:false},{day_start:day(2),...allTwins}]);
            });
            it('rewrites both forms when a refetch or a re-attribution replaces a day',async()=>{
                await seed();
                expect(await store.writeDay('site',day(0),slots(day(0),50),new Date(+t0+60000),jobOptions.now)).toMatchObject({status:'written'});
                expect((await twins())[0]).toEqual({day_start:day(0),...allTwins});
                expect(await reattribute(store,[await splitTariff()])).toEqual({status:'committed',rewrittenDays:3});
                expect(await twins()).toEqual([0,1,2].map(n=>({day_start:day(n),...allTwins})));
            });
            it('keeps the revision of an identical refetch, archived or not',async()=>{
                await seed();
                const objects=new MemoryObjectStore('test-bucket');
                await archive(objects,[day(0)]);
                const before=await pointerOf();
                const archivedStore=storeWith(objects);
                for(const n of [0,1])expect(await archivedStore.writeDay('site',day(n),slots(day(n),n+1),new Date(+t0+60000),jobOptions.now))
                    .toMatchObject({status:'unchanged',revision:before[n].revision});
                expect(await pointerOf()).toEqual(before);
            });
            it('verifies the digests in PostgreSQL and catches a corrupted checksum',async()=>{
                await seed();
                const verifies=()=>pool.query<{day:boolean;range:boolean;latest:boolean}>(`SELECT public.verify_compact_day_metadata('site',day_start,true) AS day,
                    public.verify_compact_day_range('site',day_start,day_end) AS range,public.verify_compact_latest_metadata('site',day_start) AS latest
                    FROM "EnergyDayArchive" WHERE day_start=$1`,[day(2)]);
                expect((await verifies()).rows).toEqual([{day:true,range:true,latest:true}]);
                for(const column of ['metadata_checksum','latest_checksum','checksum']) {
                    await pool.query(`UPDATE "EnergyDayArchive" SET ${column}=repeat('0',64),${column}_bin=decode(repeat('0',64),'hex') WHERE day_start=$1`,[day(2)]);
                    await expect(verifies(),column).rejects.toThrow(/(Day|Latest) metadata mismatch/);
                    await pool.query('TRUNCATE "EnergyDayArchive" CASCADE');
                    await seed();
                }
            });
            it('refuses a bytea checksum that differs from its hex column, has the wrong length, or has no hex column',async()=>{
                await seed();
                for(const [column,value] of [['checksum_bin',"decode(repeat('0',64),'hex')"],['payload_checksum_bin',"decode(repeat('0',62),'hex')"],
                    ['metadata_checksum_bin',"'\\x00'::bytea"],['latest_checksum_bin',"decode(repeat('1',64),'hex')"]]) {
                    await expect(pool.query(`UPDATE "EnergyDayArchive" SET ${column}=${value} WHERE day_start=$1`,[day(2)]),column).rejects.toThrow(`EnergyDayArchive_${column}_check`);
                }
                // A hex edit that leaves its twin behind is refused too, so the twin is never silently stale.
                await expect(pool.query(`UPDATE "EnergyDayArchive" SET payload_checksum=repeat('0',64) WHERE day_start=$1`,[day(2)])).rejects.toThrow('EnergyDayArchive_payload_checksum_bin_check');
                await expect(pool.query(`UPDATE "EnergyDayArchive" SET latest_metadata=NULL,latest_checksum=NULL WHERE day_start=$1`,[day(2)])).rejects.toThrow('EnergyDayArchive_latest_checksum_bin_check');
            });
            it('serves hex as the /days ETag input',async()=>{
                await seed();
                const hex=(await stored()).map(r=>r.payload_checksum);
                const versions=async()=>(await store.getDayVersions('site',day(0),day(3),jobOptions.now)).map(v=>v.payloadChecksum);
                expect(await versions()).toEqual(hex);
            });
        });
        describe('compact day rows',()=>{
            const rowShape=async()=>(await pool.query(`SELECT day_start,attribution IS NOT NULL AS inline_timeline,attribution_id IS NOT NULL AS shared_timeline,
                latest_metadata IS NOT NULL AS latest,latest_checksum IS NOT NULL AS latest_checksum FROM "EnergyDayArchive" ORDER BY day_start`)).rows;
            const sharedTimelines=async()=>(await pool.query('SELECT count(*)::int AS n FROM "DayAttribution"')).rows[0].n;
            /** Rows as the code before this change wrote them: the timeline inline. */
            const inlineTimelines=()=>pool.query(`UPDATE "EnergyDayArchive" SET attribution=public.day_attribution_of(attribution,attribution_id),attribution_id=NULL
                WHERE status IS DISTINCT FROM 'empty'`);
            it('moves timelines to shared rows and drops the latest projection of archived days, with every read unchanged',async()=>{
                await seed();
                await inlineTimelines();
                const objects=new MemoryObjectStore('test-bucket');
                await archive(objects,[day(0),day(1)]);
                const archived=storeWith(objects);
                const before=await reads(archived);
                expect(await compactDayRows(pool,{limit:1000})).toBe(3);
                expect(await rowShape()).toEqual([0,1,2].map(n=>({day_start:day(n),inline_timeline:false,shared_timeline:true,
                    latest:n===2,latest_checksum:n===2})));
                // Three days under one all-day schedule share one timeline.
                expect(await sharedTimelines()).toBe(1);
                expect(await reads(archived)).toEqual(before);
                // Idempotent: nothing is left to compact.
                expect(await compactDayRows(pool,{limit:1000})).toBe(0);
            });
            it('compacts in batches of at most the limit',async()=>{
                await seed();
                await inlineTimelines();
                expect(await compactDayRows(pool,{limit:2})).toBe(2);
                expect(await compactDayRows(pool,{limit:2})).toBe(1);
                expect(await compactDayRows(pool,{limit:2})).toBe(0);
            });
            it('leaves a legacy per-day timeline inline, where sharing saves nothing',async()=>{
                await seed();
                await inlineTimelines();
                await pool.query(`UPDATE "EnergyDayArchive" SET attribution=jsonb_set(attribution,'{timelineRevision}','"v1-conversion:0e3e4a39-1cd0-4450-bc48-d3cb702555d7"') WHERE day_start=$1`,[day(0)]);
                expect(await compactDayRows(pool,{limit:1000})).toBe(2);
                expect((await rowShape())[0]).toMatchObject({inline_timeline:true,shared_timeline:false});
                expect(await compactDayRows(pool,{limit:1000})).toBe(0);
            });
            it('writes new days with a shared timeline and archives them without the latest projection',async()=>{
                await seed();
                expect(await rowShape()).toEqual([0,1,2].map(n=>({day_start:day(n),inline_timeline:false,shared_timeline:true,latest:true,latest_checksum:true})));
                const objects=new MemoryObjectStore('test-bucket'),archived=storeWith(objects);
                const before=await reads(archived);
                const rows=await archived.readMonthForArchive('site',day(0),day(2));
                const {body,entries}=packArchiveObject(rows.map(r=>({dayStart:r.dayStart,payload:r.payload,payloadChecksum:r.payloadChecksum})));
                await objects.put(prefix,body);
                expect(await archived.attachArchivePointers('site',entries.map((e,i)=>({dayStart:e.dayStart,revision:rows[i].revision,
                    pointer:{bucket:objects.bucket,object:prefix,offset:e.offset,length:e.length}})))).toEqual({attached:2,skipped:0});
                expect((await rowShape()).map(r=>r.latest)).toEqual([false,false,true]);
                expect(await reads(archived)).toEqual(before);
                expect(await compactDayRows(pool,{limit:1000})).toBe(0);
            });
            it('keeps the revision of an identical refetch of a compacted archived day',async()=>{
                await seed();
                const objects=new MemoryObjectStore('test-bucket');
                await archive(objects,[day(0)]);
                await compactDayRows(pool,{limit:1000});
                const before=await pointerOf();
                expect(await storeWith(objects).writeDay('site',day(0),slots(day(0),1),new Date(+t0+60000),jobOptions.now))
                    .toMatchObject({status:'unchanged',revision:before[0].revision});
                expect((await rowShape())[0]).toMatchObject({shared_timeline:true,latest:false});
            });
            it('re-attribution repoints a compacted archived day at its new shared timeline',async()=>{
                // An earlier test splits the seeded schedule; start from the all-day one.
                await pool.query('UPDATE "TariffSchedule" SET to_hour=24 WHERE id=2');
                await seed();
                const objects=new MemoryObjectStore('test-bucket');
                await archive(objects,[day(0),day(1),day(2)]);
                await compactDayRows(pool,{limit:1000});
                const ids=async()=>(await pool.query('SELECT DISTINCT attribution_id::text AS id FROM "EnergyDayArchive"')).rows.map(r=>r.id);
                const [old]=await ids();
                const archived=storeWith(objects);
                expect(await reattribute(archived,[await splitTariff()])).toEqual({status:'committed',rewrittenDays:3});
                const now=await ids();
                expect(now).toHaveLength(1);
                expect(now[0]).not.toBe(old);
                expect(await rowShape()).toEqual([0,1,2].map(n=>({day_start:day(n),inline_timeline:false,shared_timeline:true,latest:false,latest_checksum:false})));
                const timeline=(await pool.query('SELECT attribution FROM "DayAttribution" WHERE id=$1::bigint',[now[0]])).rows[0].attribution;
                expect(timeline.segments.map((s:{scheduleId:number})=>s.scheduleId)).toEqual([2,8]);
                expect((await archived.readScalarSnapshot('site',day(0),day(3),{billing:true,coverage:true})).aggregates).toHaveLength(6);
            });
            it('refuses a shared id whose stored timeline differs, instead of sharing the wrong one',async()=>{
                const timeline={timelineRevision:'effective-tariff:1',segments:[{offset:0,tariffId:1,scheduleId:2}]};
                const id=(await pool.query('SELECT public.intern_day_attribution($1::jsonb)::text AS id',[JSON.stringify(timeline)])).rows[0].id;
                expect((await pool.query('SELECT public.intern_day_attribution($1::jsonb)::text AS id',[JSON.stringify(timeline)])).rows[0].id).toBe(id);
                await pool.query(`UPDATE "DayAttribution" SET attribution=jsonb_set(attribution,'{timelineRevision}','"other"') WHERE id=$1::bigint`,[id]);
                await expect(pool.query('SELECT public.intern_day_attribution($1::jsonb)',[JSON.stringify(timeline)])).rejects.toThrow('Day attribution hash collision');
            });
        });
        it('does not hold a pooled connection while reading from the object store',async()=>{
            await seed();
            const objects=new MemoryObjectStore('test-bucket');
            await archive(objects,[day(0),day(1),day(2)]);
            let waiting=-1;
            const real=objects.getRange.bind(objects);
            objects.getRange=async(...a)=>{waiting=pool.totalCount-pool.idleCount;return real(...a);};
            await storeWith(objects).readSnapshot('site',day(0),day(3));
            expect(waiting).toBe(0);
        });
        it('preserves history reads and writes after dropping the hex checksum columns', async () => {
            await pool.query('UPDATE "TariffSchedule" SET to_hour=24 WHERE id=2');
            await seed();
            const objects = new MemoryObjectStore('test-bucket');
            await archive(objects, [day(0)]);
            const archived = storeWith(objects);
            const before = await reads(archived);
            const fileNode = async () => (await pool.query<{ node: string }>(
                `SELECT pg_relation_filenode('"EnergyDayArchive"')::text AS node`)).rows[0].node;
            const originalFile = await fileNode();
            const migrationDir = new URL('../../../db-migrations/', import.meta.url);
            const filename = readdirSync(migrationDir).find(name => name.endsWith('_drop_day_checksum_hex.sql'));
            if (!filename) throw new Error('Missing migration _drop_day_checksum_hex.sql');
            const sql = readFileSync(new URL(filename, migrationDir), 'utf8');

            // A hex-only legacy row must stop the drop, and rollback must leave the old schema usable.
            await pool.query(`UPDATE "EnergyDayArchive" SET checksum_bin=NULL WHERE day_start=$1`, [day(2)]);
            const migrationClient = await pool.connect();
            try {
                await expect(migrationClient.query(sql)).rejects.toThrow('Day checksum conversion is incomplete');
            } finally {
                await migrationClient.query('ROLLBACK');
                migrationClient.release();
            }
            expect(await fileNode()).toBe(originalFile);
            await pool.query(`UPDATE "EnergyDayArchive" SET checksum_bin=decode(checksum,'hex') WHERE day_start=$1`, [day(2)]);

            await pool.query(sql);
            const rewrittenFile = await fileNode();
            expect(rewrittenFile).not.toBe(originalFile);
            await pool.query(sql);
            expect(await fileNode()).toBe(rewrittenFile);
            const hexColumns = await pool.query(`SELECT 1 FROM information_schema.columns
                WHERE table_schema='public' AND table_name='EnergyDayArchive'
                    AND column_name IN ('checksum','payload_checksum','metadata_checksum','latest_checksum')`);
            expect(hexColumns.rows).toEqual([]);
            expect(await reads(archived)).toEqual(before);

            const verifiers = await pool.query(`SELECT
                public.verify_compact_day_metadata('site',$1,true) AS day,
                public.verify_compact_day_range('site',$1,$2) AS range,
                public.verify_compact_latest_metadata('site',$1) AS latest`, [day(2), day(3)]);
            expect(verifiers.rows).toEqual([{ day: true, range: true, latest: true }]);
            for (const column of ['checksum_bin', 'payload_checksum_bin', 'metadata_checksum_bin', 'latest_checksum_bin']) {
                await expect(pool.query(`UPDATE "EnergyDayArchive" SET ${column}=decode('ff','hex') WHERE day_start=$1`, [day(2)]))
                    .rejects.toThrow(`EnergyDayArchive_${column}_check`);
            }
            await expect(pool.query(`UPDATE "EnergyDayArchive" SET latest_checksum_bin=NULL WHERE day_start=$1`, [day(2)]))
                .rejects.toThrow('EnergyDayArchive_latest_metadata_pair');
            await expect(pool.query(`UPDATE "EnergyDayArchive" SET metadata_checksum_bin=NULL WHERE day_start=$1`, [day(2)]))
                .rejects.toThrow('EnergyDayArchive_metadata_check');
            await expect(pool.query(`UPDATE "EnergyDayArchive" SET payload_checksum_bin=NULL WHERE day_start=$1`, [day(0)]))
                .rejects.toThrow('EnergyDayArchive_empty_record_check');

            expect(await archived.writeDay('site', day(1), slots(day(1), 50), new Date(+t0 + 60000), jobOptions.now))
                .toMatchObject({ status: 'written' });
            const rows = await archived.readMonthForArchive('site', day(1), day(2));
            const { body, entries } = packArchiveObject(rows.map(row => ({
                dayStart: row.dayStart, payload: row.payload, payloadChecksum: row.payloadChecksum,
            })));
            const key = 'post-contract.bin';
            await objects.put(key, body);
            const [entry] = entries;
            expect(await archived.attachArchivePointers('site', [{
                dayStart: entry.dayStart, revision: rows[0].revision,
                pointer: { bucket: objects.bucket, object: key, offset: entry.offset, length: entry.length },
            }])).toEqual({ attached: 1, skipped: 0 });
            // The fixture attached day zero without using the current writer, so compaction still clears its projection.
            expect(await compactDayRows(pool, { limit: 1000 })).toBe(1);
            expect(await compactDayRows(pool, { limit: 1000 })).toBe(0);
            expect(await archived.readEnergyDays('site', day(0), day(3), null, 10)).toHaveLength(3);
        });
    });
});
