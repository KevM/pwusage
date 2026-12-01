/** Day-record persistence (`EnergyDayArchive` + `EnergyDaySummary`): the only energy history store. */
import { deepStrictEqual } from 'node:assert';
import { createHash,randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { LatestEnergySnapshot,LatestBatterySoc,CycleAggregateRow,DailyCoverageStat } from '../energy-repo';
import type { Tariff } from '../db-types';
import { addDaysInSiteTimezone, getSiteMidnight } from '../date-utils';
import type {EnergyDayRecord} from './compact-day-record';
import { decodeDayFlows, decodeDaySamples, decodeDaySolar, encodeDaySamples, toSample, type DayArchive, type DayRollup, type EnergySample } from './compact-energy';
import {buildLatestMetadata,verifyLatestMetadata,type LatestMetadata,type LatestSample} from './compact-latest-metadata';
import { buildDayMetadataV3, type SummarizedHistoryDay } from './compact-day-metadata';
import { DAY_GAP_HEAL_DAYS, dayStatus, deriveDayAttribution, type DayAttribution, type DayRecordStatus, type DayStatus, type EmptyDayState } from './day-attribution';
import { Schedule } from '../schedule';
import {beginTransaction} from '../pg-transaction';
import { ArchiveReadError, type ArchiveObjectStore } from '../history-archive/object-store';
import { objectStoreFromEnv } from '../history-archive/config';
import { checksumHexSql, hexToBinSql } from '../history-archive/checksum-columns';
import { POINTER_COLUMNS_SQL, resolveArchivedPayloads, type PointerColumns } from '../history-archive/payload-resolver';
import type { HistoryReadStats } from '../history-read-stats';
import type { ScalarHistoryMode, ScalarHistorySnapshot, AggregateHistorySnapshot, FinalizedHistoryDay, HistorySnapshot, HistorySnapshotStore } from './compact-history-reader';
import { siteAuthRestoredSql, siteConnectionUserSql } from '../site-outage-sql';
import { siteLocalDateString } from '../tariff-timeline';
import { TariffTimelineRepo } from '../tariff-timeline-repo';
import { invalidateClosedDayDerivedCaches } from '../history-day-reads';

type ArchiveRecord=EnergyDayRecord;
/**
 * The archive day of `alias` containing timestamp `ts`. Days start at site-local
 * midnight and last at most 25 hours, so the lower bound on `day_start` keeps the
 * index range to a day or two; without it, a per-row probe scans every earlier
 * day of the site (5.5 s on production for gap-heal's 14-day pre-check).
 */
export const ARCHIVE_DAY_CONTAINS_SQL=(ts:string,alias='a')=>`${alias}.day_start<=${ts} AND ${alias}.day_start>${ts}-interval '2 days' AND ${ts}<${alias}.day_end`;
export const SETTLED_ARCHIVE_DAY_SQL=`(a.format_version=2 AND a.metadata_version=3 AND ${checksumHexSql('metadata_checksum','a.')} IS NOT NULL AND a.status IN ('complete','gapped'))`;
/** The current sample/metadata format, with a verifiable day digest. */
const MODERN_METADATA_SQL=(alias='')=>`${alias}format_version=2 AND ${alias}metadata_version=3 AND ${checksumHexSql('metadata_checksum',alias)} IS NOT NULL`;
/**
 * Archive rows that hold samples. An `empty` day record (Tesla answered the day with
 * no samples) has no payload, digest, projection or summaries: readers treat it as
 * "checked, no data" by skipping it.
 */
export const HAS_SAMPLES_SQL=(alias='')=>`${alias}status IS DISTINCT FROM 'empty'`;
/**
 * An empty answer is Tesla's final one: requested after the day ended, and older than the gap-heal
 * window counted from the later of the day's end and the owner's last Tesla access restore.
 * Expects `a` (archive), `s` (Site), `u` (User), `$4` = now and `$5` = DAY_GAP_HEAL_DAYS.
 */
const SETTLED_EMPTY_ANSWER_SQL=`(a.fetched_at >= a.day_end AND GREATEST(a.day_end,${siteAuthRestoredSql()}) < $4::timestamptz - make_interval(days => $5))`;

type PointerKeys = keyof PointerColumns;
type DetailArchiveRecord = Pick<ArchiveRecord, 'site_id'|'day_start'|'day_end'|'revision'|'format_version'|'metadata_version'|'codec'|'axis'|'checksum'|'expected_slots'|'attribution_complete'|'attribution'|PointerKeys>;
/** A row whose payload is in hand: stored inline, or fetched from the object store. */
type WithPayload<T extends {payload:Buffer|null}> = T & {payload:Buffer};
const hasPayload=<T extends {payload:Buffer|null}>(row:T):row is WithPayload<T>=>row.payload!==null;
type ResolvedDetail = WithPayload<DetailArchiveRecord>;
/** The status is non-null: the read filters `status IS NOT NULL`. */
type SolarArchiveRecord = Omit<Pick<ArchiveRecord, 'site_id'|'day_start'|'day_end'|'status'|'fetched_at'|'codec'|'axis'|'checksum'|'expected_slots'|PointerKeys>,'status'> & { status: DayRecordStatus };
/** A stored day's solar samples; `samples` is empty for an `empty` day. */
export interface SolarHistoryDay { dayStart:Date; status:DayRecordStatus; fetchedAt:Date|null; expectedSlots:number; samples:{timestamp:Date;solarWh:number}[] }
/** A stored day's energy flow samples; `samples` is empty for an `empty` day. */
export interface EnergyHistorySample { timestamp:Date; solarWh:number; loadWh:number; gridWh:number; batteryWh:number; batterySoc:number|null }
export interface EnergyHistoryDay { dayStart:Date; status:DayRecordStatus; fetchedAt:Date|null; expectedSlots:number; samples:EnergyHistorySample[] }
/** A stored day's identity without its samples: `revision` and `payloadChecksum` change whenever the samples do. */
export interface DayVersion { dayStart:Date; status:DayRecordStatus; fetchedAt:Date|null; expectedSlots:number; revision:string; payloadChecksum:string|null; settledEmpty:boolean }
/**
 * A row's segment timeline: inline on rows written before `DayAttribution`, otherwise shared by content
 * through `attribution_id` (migration 20261201120542_day_row_footprint). Read it only through this.
 */
export const DAY_ATTRIBUTION_SQL=(alias='')=>`public.day_attribution_of(${alias}attribution,${alias}attribution_id)`;
const detailColumns = `site_id,day_start,day_end,revision,format_version,metadata_version,codec,axis,${checksumHexSql('checksum')} AS checksum,payload,expected_slots,attribution_complete,${DAY_ATTRIBUTION_SQL()} AS attribution,`+POINTER_COLUMNS_SQL;
const archiveOf=(a:ResolvedDetail):DayArchive=>({codec:a.codec,axis:a.axis,sha256:a.checksum,data:a.payload,expectedSlots:a.expected_slots});
type LatestArchiveRecord=Pick<ArchiveRecord,'site_id'|'day_start'|'day_end'|'format_version'|'metadata_version'|'checksum'|'latest_metadata'|'latest_checksum'|'archive_object'>;
const latestColumns=`site_id,day_start,day_end,format_version,metadata_version,${checksumHexSql('checksum')} AS checksum,latest_metadata,${checksumHexSql('latest_checksum')} AS latest_checksum,archive_object`;
/**
 * An archived day keeps no latest-sample projection (dropped when its payload moves to the object
 * store, to save ~330 B a row); its latest sample comes from decoding the payload instead.
 */
const projectionDropped=(a:LatestArchiveRecord):boolean=>a.latest_metadata===null&&a.latest_checksum===null&&a.archive_object!==null;
const projectedEnergy=(s:LatestSample):LatestEnergySnapshot=>({...s,timestamp:new Date(s.timestamp)});
function verifyLatest(a:LatestArchiveRecord):LatestMetadata {
    if((a.format_version!==2||a.metadata_version!==3)||!a.latest_metadata||!a.latest_checksum)throw new Error('Latest metadata mismatch');
    verifyLatestMetadata(a.latest_metadata,a.latest_checksum,{siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end),archiveChecksum:a.checksum});
    return a.latest_metadata;
}
interface SummaryRecord extends Omit<DayRollup, 'day'> { day_start: Date; revision: string }
function summary(s: SummaryRecord): DayRollup {
    return { site_id:s.site_id, day:new Date(s.day_start), tariff_id:Number(s.tariff_id),
        tariff_schedule_id:s.tariff_schedule_id===null ? null : Number(s.tariff_schedule_id),
        load_power:Number(s.load_power), solar_power:Number(s.solar_power), grid_power:Number(s.grid_power), battery_power:Number(s.battery_power),
        sample_import_wh:Number(s.sample_import_wh), sample_export_wh:Number(s.sample_export_wh),
        sample_charge_wh:Number(s.sample_charge_wh), sample_discharge_wh:Number(s.sample_discharge_wh), sample_count:Number(s.sample_count) };
}
/** A day's chart payload and summaries for the reader; format 2 carries its segment timeline. */
function detailDay(a:ResolvedDetail,summaries:SummaryRecord[]):FinalizedHistoryDay {
    if((a.format_version!==2||a.metadata_version!==3)||!a.attribution)throw new Error('Unsupported archive version');
    return {siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end),attributionComplete:a.attribution_complete,archive:archiveOf(a),
        summaries:summaries.filter(s=>s.revision===a.revision).map(summary),attribution:a.attribution};
}
/**
 * `superseded`: the stored record came from a newer (or the same) fetch and was kept.
 * `checked-empty`: Tesla answered with no samples for a day with nothing stored; recorded as an `empty` day record.
 * `empty`: Tesla answered with no samples for a day that has a record, which were kept.
 */
export interface DayWriteResult { status:'busy'|'empty'|'checked-empty'|'written'|'unchanged'|'superseded'; revision?:string; attributionComplete?:boolean; dayStatus?:DayStatus }
/** Where an archived day's payload lives in the object store. */
export interface ArchivePointer { bucket: string; object: string; offset: number; length: number }
/** The site's writer lock is held by a day write, re-attribution or maintenance run; retry later. */
export class ArchiveBusyError extends Error {
    constructor(siteId: string) {
        super(`Archive writer lock busy for site ${siteId}`);
        this.name = 'ArchiveBusyError';
    }
}
/** A non-empty day with its payload in hand (stored inline or fetched from its object). */
export interface MonthArchiveDay { dayStart: Date; revision: string; payload: Buffer; payloadChecksum: string; pointer: ArchivePointer | null }
export interface ReattributeArchiveChunkParams {
    siteId: string;
    timezone: string;
    candidates: Array<{ dayStart: Date; dayEnd: Date; tariffs: Tariff[] }>;
    now?: Date;
    checkpoint: (client: PoolClient) => Promise<boolean>;
}
export interface ReattributeArchiveChunkResult {
    status: 'committed' | 'busy' | 'superseded';
    rewrittenDays: number;
}
type PreparedDay={archive:DayArchive;summaries:DayRollup[];attributionComplete:boolean;metadata:SummarizedHistoryDay;payloadChecksum:string;
    latest:{data:LatestMetadata;checksum:string};record:{attribution:DayAttribution;status:DayStatus;fetchedAt:Date}};

export class CompactHistoryStore implements HistorySnapshotStore {
    constructor(private readonly pool: Pool,private readonly transactionTimeoutMs?:number,private readonly mutationGuard?:(client:PoolClient)=>Promise<void>,private readonly objectStore:ArchiveObjectStore|null=objectStoreFromEnv()) {
        if(transactionTimeoutMs!==undefined&&(!Number.isInteger(transactionTimeoutMs)||transactionTimeoutMs<1||transactionTimeoutMs>15000))throw new Error('Invalid archive transaction budget');
    }
    /** Fetches archived payloads from the object store; call after the read transaction commits. */
    private async withPayloads<T extends PointerColumns>(rows:T[]):Promise<WithPayload<T>[]> {
        const resolved=await resolveArchivedPayloads(rows,this.objectStore);
        return resolved.map(row=>{
            if(!hasPayload(row))throw new ArchiveReadError('Day record has neither a payload nor an archive pointer');
            return row;
        });
    }
    private async boundTransaction(client:PoolClient):Promise<void> {
        if(this.transactionTimeoutMs!==undefined) {
            // A transaction timeout terminates the backend. Consume its asynchronous
            // connection error as well as the query rejection; destroy on release.
            client.on('error',()=>undefined);
            await client.query("SELECT set_config('transaction_timeout',$1,true)",[`${this.transactionTimeoutMs}ms`]);
        }
    }

    async readSnapshot(siteId: string, start: Date, end: Date): Promise<HistorySnapshot> {
        const read = await this.readSnapshotRows(siteId, start, end);
        if (!read) return { days: [] };
        // Object-store I/O runs after the transaction's connection is back in the pool.
        const rows = await this.withPayloads(read.rows);
        return { days: rows.map(a => detailDay(a, read.summaries)) };
    }
    private async readSnapshotRows(siteId: string, start: Date, end: Date): Promise<{rows:DetailArchiveRecord[];summaries:SummaryRecord[]}|null> {
        if (!siteId || !Number.isSafeInteger(+start) || !Number.isSafeInteger(+end) || +end - +start > 366 * 86400000) throw new Error('History window invalid or exceeds 366 days');
        if (start >= end) return null;
        const client = await this.pool.connect();
        try {
            await beginTransaction(client,'ISOLATION LEVEL REPEATABLE READ READ ONLY');
            await client.query("SET LOCAL statement_timeout = '15s'");
            const archives = await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive"
                WHERE site_id=$1 AND day_start < $3 AND day_end > $2 AND ${HAS_SAMPLES_SQL()} ORDER BY day_start`, [siteId,start,end]);
            const summaries = await client.query<SummaryRecord>(`SELECT s.* FROM "EnergyDaySummary" s
                JOIN "EnergyDayArchive" a USING (site_id,day_start,revision)
                WHERE a.site_id=$1 AND a.day_start < $3 AND a.day_end > $2
                ORDER BY s.day_start,s.tariff_id,s.tariff_schedule_id NULLS FIRST`, [siteId,start,end]);
            await client.query('COMMIT');
            return { rows: archives.rows, summaries: summaries.rows };
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
    }

    async getLatestEnergyData(siteId:string,asOf=new Date()):Promise<LatestEnergySnapshot|null> {
        // Newest day first; the older day is only looked at (and verified) when the newer one yields nothing.
        for(let index=0;index<2;index++) {
            const c=await this.latestEnergyCandidate(siteId,asOf,index);
            if(!c)return null;
            if('projected' in c)return c.projected;
            const [detail]=await this.withPayloads([c.detail]);
            const row=this.decodeSamples(detail).findLast(r=>r.timestamp<=asOf);
            if(row)return {timestamp:row.timestamp,batterySoc:row.battery_soc??null,batteryPower:row.battery_power,solarPower:row.solar_power,gridPower:row.grid_power,loadPower:row.load_power};
        }
        return null;
    }
    /** The `index`th newest day: a projected sample answers outright; otherwise its row is decoded after the commit. */
    private async latestEnergyCandidate(siteId:string,asOf:Date,index:number):Promise<{projected:LatestEnergySnapshot}|{detail:DetailArchiveRecord}|null> {
        if(!siteId||!Number.isSafeInteger(+asOf))throw new Error('Invalid latest energy window');
        const client=await this.pool.connect();
        try {
            await beginTransaction(client,'ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SET LOCAL statement_timeout='15s'");
            const a=(await client.query<LatestArchiveRecord>(`SELECT ${latestColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start<=$2
                AND ${HAS_SAMPLES_SQL()} ORDER BY day_start DESC LIMIT 1 OFFSET $3`,[siteId,asOf,index])).rows[0];
            let candidate:{projected:LatestEnergySnapshot}|{detail:DetailArchiveRecord}|null=null;
            if(a) {
                const latest=projectionDropped(a)?null:verifyLatest(a);
                if(latest&&latest.sample.timestamp<=+asOf)candidate={projected:projectedEnergy(latest.sample)};
                else candidate={detail:(await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2`,[siteId,a.day_start])).rows[0]};
            }
            await client.query('COMMIT');
            return candidate;
        } catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }

    async getLatestBatterySoc(siteId:string,since:Date,now=new Date()):Promise<LatestBatterySoc|null> {
        const read=await this.latestBatterySocRows(siteId,since,now);
        if(!read.details.length)return read.result;
        let result=read.result;
        for(const detail of await this.withPayloads(read.details)) {
            const sample=this.decodeSamples(detail).findLast(s=>s.battery_soc!==null&&s.timestamp>=since&&s.timestamp<=now);
            if(sample&&(!result||+sample.timestamp>+result.timestamp))result={timestamp:new Date(+sample.timestamp),value:sample.battery_soc!};
        }
        return result;
    }
    /**
     * The newest projected SOC in the window, plus the days whose payload must be decoded after the
     * commit: the day containing a historical cutoff (its projection may be later than `now`), and
     * archived days, which keep no projection.
     */
    private async latestBatterySocRows(siteId:string,since:Date,now:Date):Promise<{result:LatestBatterySoc|null;details:DetailArchiveRecord[]}> {
        if(!siteId||!Number.isSafeInteger(+since)||!Number.isSafeInteger(+now)||+now-+since>366*86400000)throw new Error('Invalid SOC window or exceeds 366 days');
        if(since>now)return {result:null,details:[]};
        const client=await this.pool.connect();
        try {
            await beginTransaction(client,'ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SET LOCAL statement_timeout='15s'");
            const guard=(await client.query<{verified:boolean;missing:boolean;cut:boolean}>(`SELECT COALESCE(bool_and(CASE WHEN latest_metadata IS NULL THEN true
                    WHEN format_version=2 AND metadata_version=3 THEN public.verify_compact_latest_metadata(site_id,day_start) ELSE false END),true) AS verified,
                COALESCE(bool_or(latest_metadata IS NULL AND archive_object IS NULL),false) AS missing,
                COALESCE(bool_or(day_end>$3 AND (latest_metadata->'soc'->>'timestamp')::bigint>$4),false) AS cut
                FROM "EnergyDayArchive" WHERE site_id=$1 AND day_end>$2 AND day_start<=$3 AND ${HAS_SAMPLES_SQL()}`,[siteId,since,now,+now])).rows[0];
            if(!guard.verified)throw new Error('Latest metadata mismatch');
            if(guard.missing)throw new Error('Latest SOC metadata missing');
            // A projected SOC lies inside its own day, so the window's days bound the scan (primary key).
            const archive=(await client.query<LatestArchiveRecord>(`SELECT ${latestColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_end>$4 AND day_start<=$5
                AND latest_metadata IS NOT NULL
                AND (latest_metadata->'soc'->>'timestamp')::bigint >= $2 AND (latest_metadata->'soc'->>'timestamp')::bigint <= $3
                ORDER BY (latest_metadata->'soc'->>'timestamp')::bigint DESC LIMIT 1`,[siteId,+since,+now,since,now])).rows[0];
            let result:LatestBatterySoc|null=null;
            if(archive) {
                const charge=verifyLatest(archive).soc;
                if(charge)result={timestamp:new Date(charge.timestamp),value:charge.value};
            }
            // Only the day containing the cutoff can project a SOC after it while holding earlier SOC
            // samples (a historical cutoff); archived days have no projection. Their payloads are read just then.
            const details=(await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_end>$2 AND day_start<=$3
                AND ${HAS_SAMPLES_SQL()} AND ((latest_metadata IS NULL AND archive_object IS NOT NULL)${guard.cut?' OR (day_start<=$3 AND day_end>$3)':''})
                ORDER BY day_start`,[siteId,since,now])).rows;
            await client.query('COMMIT');
            return {result,details};
        }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }

    /**
     * Scalar freshness, today's open record included. Only a historical cutoff
     * before the latest sample needs the day's payload.
     */
    async getLatestTimestamp(siteId:string,asOf=new Date()):Promise<Date|null> {
        // Newest day first; the older day is only looked at (and verified) when the newer one yields nothing.
        for(let index=0;index<2;index++) {
            const c=await this.latestTimestampCandidate(siteId,asOf,index);
            if(!c)return null;
            if('latest' in c)return c.latest;
            const [detail]=await this.withPayloads([c.detail]);
            const found=this.decodeSamples(detail).findLast(sample=>sample.timestamp<=asOf)?.timestamp;
            if(found)return found;
        }
        return null;
    }
    private async latestTimestampCandidate(siteId:string,asOf:Date,index:number):Promise<{latest:Date}|{detail:DetailArchiveRecord}|null> {
        if(!siteId||!Number.isSafeInteger(+asOf)) throw new Error('Invalid site');
        const client=await this.pool.connect();
        try {
            await beginTransaction(client,'ISOLATION LEVEL REPEATABLE READ READ ONLY');
            await client.query("SET LOCAL statement_timeout='15s'");
            // The day containing asOf may have no sample at or before it yet; the previous day then has the latest.
            const archive=(await client.query<{day_start:Date;day_end:Date;last_timestamp:Date|null;verified:boolean}>(`SELECT day_start,day_end,last_timestamp,
                CASE WHEN ${MODERN_METADATA_SQL()}
                    THEN public.verify_compact_day_metadata(site_id,day_start,false) ELSE false END AS verified
                FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start<=$2 AND ${HAS_SAMPLES_SQL()} ORDER BY day_start DESC LIMIT 1 OFFSET $3`,[siteId,asOf,index])).rows[0];
            let candidate:{latest:Date}|{detail:DetailArchiveRecord}|null=null;
            if(archive) {
                if(!archive.verified||!archive.last_timestamp) throw new Error('Day metadata mismatch');
                if(archive.last_timestamp<=asOf)candidate={latest:new Date(archive.last_timestamp)};
                else candidate={detail:(await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive"
                    WHERE site_id=$1 AND day_start=$2`,[siteId,archive.day_start])).rows[0]};
            }
            await client.query('COMMIT');
            return candidate;
        } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
    }

    private decodeSamples(a:ResolvedDetail):EnergySample[] {
        if(a.format_version!==2||a.metadata_version!==3)throw new Error('Unsupported archive version');
        return decodeDaySamples(archiveOf(a),{siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end)});
    }

    private async claimMutation(client:PoolClient,siteId:string):Promise<boolean> {
        const global=await client.query<{acquired:boolean}>("SELECT pg_try_advisory_xact_lock_shared(hashtextextended('compact-energy-maintenance',0)) AS acquired");
        if(!global.rows[0].acquired)return false;
        return (await client.query<{acquired:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('compact-energy:'||$1::text,0)) AS acquired",[siteId])).rows[0].acquired;
    }

    async hasData(siteId:string):Promise<boolean> {
        const result=await this.pool.query<{present:boolean}>(`SELECT EXISTS (SELECT 1 FROM "EnergyDayArchive" WHERE site_id=$1 AND ${HAS_SAMPLES_SQL()}) AS present`,[siteId]);
        return result.rows[0].present;
    }

    async readAggregateSnapshot(siteId:string,start:Date,end:Date):Promise<AggregateHistorySnapshot> {
        const read=await this.readAggregateRows(siteId,start,end);
        const {partial}=read;
        if(!partial)return read.snapshot;
        const parts=(await this.withPayloads(partial.rows)).map(a=>detailDay(a,partial.summaries));
        return {...read.snapshot,detail:{days:parts}};
    }
    private async readAggregateRows(siteId:string,start:Date,end:Date):Promise<{snapshot:AggregateHistorySnapshot;partial:{rows:DetailArchiveRecord[];summaries:SummaryRecord[]}|null}> {
        if (!siteId || !Number.isSafeInteger(+start) || !Number.isSafeInteger(+end) || +end-+start>366*86400000) throw new Error('History window invalid or exceeds 366 days');
        if (start>=end) return {snapshot:{timezone:null,fullDays:[],detail:{days:[]}},partial:null};
        const client=await this.pool.connect();
        try {
            await beginTransaction(client,'ISOLATION LEVEL REPEATABLE READ READ ONLY');
            await client.query("SET LOCAL statement_timeout='15s'");
            const site=await client.query<{timezone:string}>('SELECT timezone FROM "Site" WHERE id=$1',[siteId]);
            // Deliberately omit payload: complete modern days require only scalar metadata.
            const full=await client.query<Omit<ArchiveRecord,'payload'>>(`SELECT site_id,day_start,day_end,revision,format_version,codec,axis,${checksumHexSql('checksum')} AS checksum,
                expected_slots,sample_count,attribution_complete,first_timestamp,last_timestamp,max_interior_gap_ms,${checksumHexSql('metadata_checksum')} AS metadata_checksum,metadata_version,${DAY_ATTRIBUTION_SQL()} AS attribution
                FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start >= $2 AND day_end <= $3 AND ${checksumHexSql('metadata_checksum')} IS NOT NULL ORDER BY day_start`,[siteId,start,end]);
            const partial=await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start<$3 AND day_end>$2
                AND NOT (day_start >= $2 AND day_end <= $3 AND ${checksumHexSql('metadata_checksum')} IS NOT NULL) AND ${HAS_SAMPLES_SQL()} ORDER BY day_start`,[siteId,start,end]);
            const summaries=(await client.query<SummaryRecord>(`SELECT s.* FROM "EnergyDaySummary" s JOIN "EnergyDayArchive" a USING (site_id,day_start,revision)
                WHERE a.site_id=$1 AND a.day_start<$3 AND a.day_end>$2 ORDER BY s.day_start,s.tariff_id,s.tariff_schedule_id NULLS FIRST`,[siteId,start,end])).rows;
            const fullDays=full.rows.map(a=>({siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end),attributionComplete:a.attribution_complete,
                sampleCount:a.sample_count,first:new Date(a.first_timestamp??NaN),last:new Date(a.last_timestamp??NaN),
                maxInteriorGapMs:a.max_interior_gap_ms??NaN,checksum:a.metadata_checksum??'',checksumVersion:a.metadata_version,summaries:summaries.filter(s=>s.revision===a.revision).map(summary),
                attribution:a.attribution!}));
            if (full.rows.some(a=>a.format_version!==2||a.metadata_version!==3)) throw new Error('Unsupported archive version');
            await client.query('COMMIT');
            return {snapshot:{timezone:site.rows[0]?.timezone??null,fullDays,detail:{days:[]}},partial:{rows:partial.rows,summaries}};
        } catch (error) { await client.query('ROLLBACK');throw error; } finally { client.release(); }
    }

    async readScalarSnapshot(siteId:string,start:Date,end:Date,mode:ScalarHistoryMode):Promise<ScalarHistorySnapshot> {
        const read=await this.readScalarRows(siteId,start,end,mode);
        const {partial}=read;
        if(!partial)return read.snapshot;
        const days=(await this.withPayloads(partial.rows)).map(a=>detailDay(a,partial.summaries));
        return {...read.snapshot,detail:{days}};
    }
    private async readScalarRows(siteId:string,start:Date,end:Date,mode:ScalarHistoryMode):Promise<{snapshot:ScalarHistorySnapshot;partial:{rows:DetailArchiveRecord[];summaries:SummaryRecord[]}|null}> {
        if(!siteId || !Number.isSafeInteger(+start)||!Number.isSafeInteger(+end)||+end-+start>366*86400000) throw new Error('History window invalid or exceeds 366 days');
        if(start>=end) return {snapshot:{timezone:null,aggregates:[],coverage:[],detail:{days:[]}},partial:null};
        const client=await this.pool.connect();
        try {
            await beginTransaction(client,'ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SET LOCAL statement_timeout='15s'");
            const currentDay = mode.currentDay;
            if (currentDay) {
                // Prove the whole-day projection answers the original sample window.
                // Repeatable read keeps the proof, digest and totals on one revision.
                const guard = await client.query<{ compatible: boolean }>(`SELECT NOT EXISTS (
                    SELECT 1 FROM "EnergyDayArchive" a WHERE a.site_id=$1
                        AND a.day_start >= $2 AND a.day_start < $4 AND ${HAS_SAMPLES_SQL('a.')}
                        AND (a.day_start = $2 AND a.day_end = $3 AND ${MODERN_METADATA_SQL('a.')}
                            AND a.axis='grid' AND a.last_timestamp < $4 AND a.attribution_complete
                            AND ${DAY_ATTRIBUTION_SQL('a.')}->'segments' = $5::jsonb) IS NOT TRUE
                ) AS compatible`, [siteId, currentDay.start, end, currentDay.cutoff, JSON.stringify(currentDay.segments)]);
                if (!guard.rows[0]?.compatible) {
                    await client.query('COMMIT');
                    return { snapshot: { currentDayCompatible: false, timezone: null, aggregates: [], coverage: [], detail: { days: [] } }, partial: null };
                }
            }
            // verify_compact_day_range checks every whole modern day in one query (raising on a
            // mismatch); only billing reads need the attribution lookup.
            const site=await client.query<{timezone:string;has_detail:boolean;verified:boolean;attribution_complete?:boolean}>(`SELECT timezone,
                EXISTS (SELECT 1 FROM "EnergyDayArchive" a WHERE a.site_id=$1 AND a.day_start<$3 AND a.day_end>$2
                    AND NOT(a.day_start >= $2 AND a.day_end <= $3 AND ${MODERN_METADATA_SQL('a.')}) AND ${HAS_SAMPLES_SQL('a.')}) AS has_detail,
                public.verify_compact_day_range($1,$2,$3) AS verified${mode.billing?`,
                COALESCE((SELECT bool_and(a.attribution_complete AND NOT EXISTS (
                    SELECT 1 FROM "EnergyDaySummary" s WHERE s.site_id=a.site_id AND s.day_start=a.day_start AND s.revision=a.revision AND s.tariff_schedule_id IS NULL
                )) FROM "EnergyDayArchive" a WHERE a.site_id=$1 AND a.day_start >= $2 AND a.day_end <= $3
                    AND ${MODERN_METADATA_SQL('a.')}),true) AS attribution_complete`:''}
                FROM "Site" WHERE id=$1`,[siteId,start,end]);
            if(site.rows[0] && !site.rows[0].verified) throw new Error('Day metadata mismatch');
            const timezone=site.rows[0]?.timezone??null;
            const aggregates:CycleAggregateRow[]=[];const coverage:DailyCoverageStat[]=[];
            const eligible=`SELECT a.site_id,a.day_start,a.revision,a.first_timestamp,a.last_timestamp,a.sample_count,a.max_interior_gap_ms,
                ${SETTLED_ARCHIVE_DAY_SQL} AS settled,(a.metadata_version=3 AND a.status='open') AS is_open,a.fetched_at FROM "EnergyDayArchive" a WHERE a.site_id=$1 AND a.day_start >= $2 AND a.day_end <= $3
                AND ${MODERN_METADATA_SQL('a.')}`;
            if(mode.billing) {
                const result=await client.query<CycleAggregateRow>(`WITH eligible AS MATERIALIZED (${eligible})
                    SELECT s.day_start AS day,s.tariff_id,s.tariff_schedule_id,s.load_power,s.solar_power,s.grid_power,s.battery_power
                    FROM "EnergyDaySummary" s JOIN eligible a USING(site_id,day_start,revision) ORDER BY day,tariff_id,tariff_schedule_id`,[siteId,start,end]);
                aggregates.push(...result.rows.map(r=>({...r,day:new Date(r.day),tariff_id:Number(r.tariff_id),tariff_schedule_id:r.tariff_schedule_id===null?null:Number(r.tariff_schedule_id),
                    load_power:Number(r.load_power),solar_power:Number(r.solar_power),grid_power:Number(r.grid_power),battery_power:Number(r.battery_power)})));
            }
            if ((mode.coverage || currentDay) && timezone) {
                const currentDayOnly = currentDay && !mode.coverage;
                const result=await client.query<{key:string;count:number;first:Date;last:Date;gap:number;settled:boolean;is_open:boolean;fetched_at:Date|null}>(`WITH eligible AS MATERIALIZED (${eligible})
                    SELECT to_char(day_start AT TIME ZONE $4::text,'YYYY-MM-DD') AS key,sample_count AS count,
                        first_timestamp AS first,last_timestamp AS last,max_interior_gap_ms AS gap,settled,is_open,fetched_at
                    FROM eligible ${currentDayOnly ? 'WHERE day_start=$5' : ''} ORDER BY day_start`,
                    currentDayOnly ? [siteId,start,end,timezone,currentDay.start] : [siteId,start,end,timezone]);
                coverage.push(...result.rows.map(r=>({localDayKey:r.key,count:r.count,first:new Date(r.first),last:new Date(r.last),maxInteriorGapMs:r.gap,archived:r.settled,
                    ...(r.is_open?{open:true}:{}),...(r.fetched_at?{fetchedAt:new Date(r.fetched_at)}:{})})));
            }
            const partial=site.rows[0]?.has_detail?await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start<$3 AND day_end>$2
                AND NOT (day_start >= $2 AND day_end <= $3 AND ${MODERN_METADATA_SQL()}) AND ${HAS_SAMPLES_SQL()} ORDER BY day_start`,[siteId,start,end]):{rows:[]};
            const summaries=partial.rows.length?(await client.query<SummaryRecord>(`SELECT s.* FROM "EnergyDaySummary" s JOIN "EnergyDayArchive" a USING(site_id,day_start,revision)
                WHERE a.site_id=$1 AND a.day_start<$3 AND a.day_end>$2 AND NOT (a.day_start >= $2 AND a.day_end <= $3 AND ${MODERN_METADATA_SQL('a.')})
                ORDER BY s.day_start,s.tariff_id,s.tariff_schedule_id NULLS FIRST`,[siteId,start,end])).rows:[];
            await client.query('COMMIT');
            return {snapshot:{...(currentDay ? {currentDayCompatible: true} : {}),
                ...(mode.billing?{attributionComplete:site.rows[0]?.attribution_complete??true}:{}),timezone,aggregates,coverage,detail:{days:[]}},
                partial:{rows:partial.rows,summaries}};
        } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
    }

    /**
     * Write one site-local day, today included, straight from a Tesla fetch as the
     * only copy (format 2: samples, plus a segment timeline from the site's current
     * tariff). No raw rows are written or read back, so it costs no read egress.
     * A newer fetch replaces changed content. An identical answer updates
     * finality without replacing samples, and an older answer is superseded.
     */
    async writeDay(siteId:string,start:Date,samples:EnergySample[],fetchedAt:Date,now=new Date()):Promise<DayWriteResult> {
        const client=await this.pool.connect();
        try {
            await beginTransaction(client,'ISOLATION LEVEL READ COMMITTED');
            await this.boundTransaction(client);
            await client.query("SET LOCAL statement_timeout = '15s'");
            await client.query("SET LOCAL lock_timeout = '3s'");
            await this.mutationGuard?.(client);
            if(!await this.claimMutation(client,siteId)) {await client.query('ROLLBACK');return {status:'busy'};}
            // The owner's last Tesla access restore restarts the gap-heal window for status.
            const site=(await client.query<{timezone:string;auth_restored_at:Date|null}>(
                `SELECT s.timezone,${siteAuthRestoredSql()} AS auth_restored_at FROM "Site" s LEFT JOIN "User" u ON u.id=${siteConnectionUserSql()} WHERE s.id=$1`,[siteId])).rows[0];
            const timezone=site?.timezone;
            if(!timezone||!Number.isSafeInteger(+start)||!Number.isSafeInteger(+now)||+start!==+getSiteMidnight(start,timezone)||start>now)throw new Error('Expected a started local day');
            // A fetch time from the future would lock the day against every later fetch.
            if(!Number.isSafeInteger(+fetchedAt)||fetchedAt>now)throw new Error('Invalid fetch time');
            const end=addDaysInSiteTimezone(start,1,timezone);
            if(samples.length>4096||samples.some(r=>r.site_id!==siteId||!(r.timestamp>=start&&r.timestamp<end)))throw new Error('Samples outside the site day');
            // Status compares sample_count with the day's 5-minute slots, so every sample must own one.
            if(samples.some(r=>(+r.timestamp-+start)%300000))throw new Error('Samples off the 5-minute grid');
            if(!samples.length) {
                // Published samples never disappear, so an empty answer for a day with stored samples is a
                // Tesla failure and changes nothing; for a day with nothing stored it is a durable check:
                // an `empty` record, whose check time (fetched_at) only moves forward.
                const kept=(await client.query<{present:boolean}>(`SELECT EXISTS(SELECT 1 FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2 AND ${HAS_SAMPLES_SQL()}) AS present`,[siteId,start])).rows[0].present;
                if(!kept)await client.query(`INSERT INTO "EnergyDayArchive" (site_id,day_start,day_end,revision,format_version,sample_count,expected_slots,
                        attribution_complete,metadata_version,status,fetched_at)
                    VALUES ($1,$2,$3,$4,2,0,$5,false,3,'empty',$6)
                    ON CONFLICT (site_id,day_start) DO UPDATE SET fetched_at=EXCLUDED.fetched_at
                    WHERE "EnergyDayArchive".status='empty' AND "EnergyDayArchive".fetched_at<EXCLUDED.fetched_at`,
                [siteId,start,end,randomUUID(),Math.ceil((+end-+start)/300000),fetchedAt]);
                await client.query('COMMIT');
                return {status:kept?'empty':'checked-empty'};
            }
            const stored=(await client.query<{revision:string;fetched_at:Date|null;status:DayRecordStatus|null;payload_checksum:string|null;
                archive_bucket:string|null;archive_object:string|null;archive_offset:number|null;archive_length:number|null}>(
                `SELECT revision,fetched_at,status,${checksumHexSql('payload_checksum')} AS payload_checksum,archive_bucket,archive_object,archive_offset,archive_length FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2 FOR UPDATE`,[siteId,start])).rows[0];
            // Samples always replace an empty record: an empty answer after they were published was a Tesla failure.
            if(stored?.fetched_at&&stored.status!=='empty'&&+fetchedAt<=+stored.fetched_at) {await client.query('COMMIT');return {status:'superseded',revision:stored.revision};}
            const sorted=samples.map(toSample).sort((a,b)=>+a.timestamp-+b.timestamp);
            const siteLocalDate = siteLocalDateString(start, timezone);
            const {tariffs}=await new TariffTimelineRepo().resolveTariffForDate(client,siteId,siteLocalDate);
            const prepared=this.prepareSamples(siteId,timezone,start,end,sorted,tariffs,fetchedAt,now,site.auth_restored_at);
            // An archived day whose stored bytes match is only trusted while its object still reads back:
            // a lost or corrupt object makes this refetch the repair, writing the fresh bytes inline.
            const sameArchivedBytes=!!stored?.archive_object&&prepared.payloadChecksum===stored.payload_checksum;
            const pointerReadable=sameArchivedBytes&&await this.archivedPayloadReadable(stored);
            if (stored && (!stored.archive_object || pointerReadable) && await this.updateUnchangedDay(client, siteId, start, prepared)) {
                await client.query('COMMIT');
                return {status:'unchanged',revision:stored.revision,attributionComplete:prepared.attributionComplete,
                    dayStatus:prepared.record.status};
            }
            // Identical bytes (only attribution changed) keep the day in the object store, as in reattributeArchiveChunk.
            const pointer=pointerReadable&&stored?.archive_object
                ?{bucket:stored.archive_bucket as string,object:stored.archive_object,offset:stored.archive_offset as number,length:stored.archive_length as number}
                :undefined;
            const revision=await this.replaceDay(client,siteId,start,end,sorted.length,prepared,pointer);
            await client.query('COMMIT');
            if (siteLocalDate < siteLocalDateString(now, timezone)) {
                invalidateClosedDayDerivedCaches(siteId);
            }
            return {status:'written',revision,attributionComplete:prepared.attributionComplete,dayStatus:prepared.record.status};
        } catch(error) {await client.query('ROLLBACK');throw error;}
        finally {client.release(this.transactionTimeoutMs!==undefined);}
    }

    /** Whether an archived row's object still returns bytes matching its checksum. */
    private async archivedPayloadReadable(row:{payload_checksum:string|null;archive_bucket:string|null;archive_object:string|null;archive_offset:number|null;archive_length:number|null}):Promise<boolean> {
        try {
            await resolveArchivedPayloads([{...row,payload:null}],this.objectStore);
            return true;
        } catch(error) {
            if(error instanceof ArchiveReadError)return false;
            throw error;
        }
    }

    /** Re-attribute changed archive days and commit the fenced re-attribution checkpoint atomically. */
    async reattributeArchiveChunk(params: ReattributeArchiveChunkParams): Promise<ReattributeArchiveChunkResult> {
        const { siteId, timezone, candidates, checkpoint } = params;
        const now = params.now ?? new Date();
        const client = await this.pool.connect();
        let rewrittenDays = 0;
        try {
            await beginTransaction(client, 'ISOLATION LEVEL READ COMMITTED');
            await this.boundTransaction(client);
            await client.query("SET LOCAL statement_timeout = '15s'");
            await client.query("SET LOCAL lock_timeout = '3s'");
            await this.mutationGuard?.(client);
            if (candidates.length > 0) {
                if (!await this.claimMutation(client, siteId)) {
                    await client.query('ROLLBACK');
                    return { status: 'busy', rewrittenDays: 0 };
                }
                const site = (await client.query<{ auth_restored_at: Date | null }>(
                    `SELECT ${siteAuthRestoredSql()} AS auth_restored_at FROM "Site" s LEFT JOIN "User" u ON u.id=${siteConnectionUserSql()} WHERE s.id=$1`,
                    [siteId]
                )).rows[0];
                const dayStarts = candidates.map(c => c.dayStart);
                const locked = (await client.query<DetailArchiveRecord & { fetched_at: Date | null; status: DayRecordStatus | null }>(
                    `SELECT ${detailColumns}, fetched_at, status FROM "EnergyDayArchive"
                     WHERE site_id=$1 AND day_start = ANY($2::timestamptz[]) FOR UPDATE`,
                    [siteId, dayStarts]
                )).rows;
                // Archived days are fetched from the object store while the rows stay locked; the lock timeout bounds waiters.
                const rows = [
                    ...await this.withPayloads(locked.filter(r => r.status !== 'empty')),
                    ...locked.filter(r => r.status === 'empty'),
                ];
                const rowByStart = new Map<number, (typeof rows)[number]>(
                    rows.map(r => [new Date(r.day_start).getTime(), r])
                );
                for (const candidate of candidates) {
                    const row = rowByStart.get(candidate.dayStart.getTime());
                    if (!row || row.status === 'empty' || !hasPayload(row)) continue;
                    const samples = this.decodeSamples(row);
                    const fetchedAt = row.fetched_at ? new Date(row.fetched_at) : now;
                    const prepared = this.prepareSamples(
                        siteId,
                        timezone,
                        candidate.dayStart,
                        candidate.dayEnd,
                        samples,
                        candidate.tariffs,
                        fetchedAt,
                        now,
                        site?.auth_restored_at ?? null
                    );
                    // Identical bytes keep the day in the object store; changed bytes land in Postgres.
                    const pointer = row.archive_object !== null && prepared.payloadChecksum === row.payload_checksum
                        ? { bucket: row.archive_bucket as string, object: row.archive_object, offset: row.archive_offset as number, length: row.archive_length as number }
                        : undefined;
                    await this.replaceDay(client, siteId, candidate.dayStart, candidate.dayEnd, samples.length, prepared, pointer);
                    rewrittenDays++;
                }
            }
            const keep = await checkpoint(client);
            if (!keep) {
                await client.query('ROLLBACK');
                return { status: 'superseded', rewrittenDays: 0 };
            }
            await client.query('COMMIT');
            return { status: 'committed', rewrittenDays };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release(this.transactionTimeoutMs !== undefined);
        }
    }

    /** Every non-empty day record starting in `[monthStart, monthEnd)`, payloads resolved; call outside any transaction. */
    async readMonthForArchive(siteId: string, monthStart: Date, monthEnd: Date): Promise<MonthArchiveDay[]> {
        if (!siteId || !Number.isSafeInteger(+monthStart) || !Number.isSafeInteger(+monthEnd) || monthStart >= monthEnd) throw new Error('Invalid archive month');
        const found = (await this.pool.query<PointerColumns & { day_start: Date; revision: string }>(
            `SELECT day_start,revision,payload,${POINTER_COLUMNS_SQL} FROM "EnergyDayArchive"
             WHERE site_id=$1 AND day_start>=$2 AND day_start<$3 AND ${HAS_SAMPLES_SQL()} AND ${checksumHexSql('payload_checksum')} IS NOT NULL
             ORDER BY day_start`, [siteId, monthStart, monthEnd])).rows;
        const rows = await this.withPayloads(found);
        return rows.map(r => ({
            dayStart: new Date(r.day_start),
            revision: r.revision,
            payload: r.payload,
            payloadChecksum: r.payload_checksum as string,
            pointer: r.archive_object === null ? null
                : { bucket: r.archive_bucket as string, object: r.archive_object, offset: Number(r.archive_offset), length: Number(r.archive_length) },
        }));
    }

    /**
     * Points days at their packed object and drops the inline payload and the latest-sample projection
     * (an archived day is settled; the latest readers decode its payload if they ever reach it). A day whose revision changed
     * since it was packed is skipped and keeps its payload. Throws ArchiveBusyError when the site's writer lock is held.
     */
    async attachArchivePointers(siteId: string, entries: Array<{ dayStart: Date; revision: string; pointer: ArchivePointer }>): Promise<{ attached: number; skipped: number }> {
        if (!entries.length) return { attached: 0, skipped: 0 };
        const client = await this.pool.connect();
        try {
            await beginTransaction(client, 'ISOLATION LEVEL READ COMMITTED');
            await this.boundTransaction(client);
            await client.query("SET LOCAL statement_timeout = '15s'");
            await client.query("SET LOCAL lock_timeout = '3s'");
            await this.mutationGuard?.(client);
            if (!await this.claimMutation(client, siteId)) {
                await client.query('ROLLBACK');
                throw new ArchiveBusyError(siteId);
            }
            let attached = 0;
            for (const e of entries) {
                const result = await client.query(
                    `UPDATE "EnergyDayArchive" SET payload=NULL,archive_bucket=$4,archive_object=$5,archive_offset=$6,archive_length=$7,
                        latest_metadata=NULL,latest_checksum=NULL,latest_checksum_bin=NULL
                     WHERE site_id=$1 AND day_start=$2 AND revision=$3 AND ${HAS_SAMPLES_SQL()} AND ${checksumHexSql('payload_checksum')} IS NOT NULL`,
                    [siteId, e.dayStart, e.revision, e.pointer.bucket, e.pointer.object, e.pointer.offset, e.pointer.length]);
                attached += result.rowCount ?? 0;
            }
            await client.query('COMMIT');
            return { attached, skipped: entries.length - attached };
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release(this.transactionTimeoutMs !== undefined);
        }
    }

    /**
     * Records an object no row references so the tombstone sweep deletes it. When the site no
     * longer exists (deleted while the object was uploading) the tombstone is `delete_now` and
     * this returns true, so the caller can remove the object right away.
     */
    async tombstoneObject(bucket: string, objectKey: string, siteId: string): Promise<boolean> {
        const {rows} = await this.pool.query<{delete_now:boolean}>(
            `INSERT INTO "ArchiveObjectTombstone" (bucket,object_key,delete_now)
             VALUES ($1,$2,NOT EXISTS (SELECT 1 FROM "Site" WHERE id=$3))
             ON CONFLICT (bucket,object_key) DO UPDATE
                SET delete_now = "ArchiveObjectTombstone".delete_now OR EXCLUDED.delete_now
             RETURNING delete_now`,
            [bucket, objectKey, siteId]);
        return rows[0]?.delete_now === true;
    }

    private async readArchivedDays<T>(
        siteId:string,
        from:Date,
        end:Date,
        changedSince:Date|null,
        limit:number,
        decodeSamples:(archive:DayArchive,identity:{siteId:string;start:Date;end:Date})=>T[],
        stats?:HistoryReadStats,
    ):Promise<{dayStart:Date;status:DayRecordStatus;fetchedAt:Date|null;expectedSlots:number;samples:T[]}[]> {
        if(!siteId||!Number.isSafeInteger(+from)||!Number.isSafeInteger(+end)||!Number.isSafeInteger(limit)||limit<1)throw new Error('Invalid solar history request');
        const params:unknown[]=changedSince?[siteId,from,end,changedSince,limit]:[siteId,from,end,limit];
        const dbStart=performance.now();
        const found=(await this.pool.query<SolarArchiveRecord>(`SELECT site_id,day_start,day_end,status,fetched_at,codec,axis,${checksumHexSql('checksum')} AS checksum,payload,expected_slots,${POINTER_COLUMNS_SQL}
            FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start>=$2 AND day_start<$3 AND status IS NOT NULL${changedSince?' AND fetched_at>$4':''}
            ORDER BY day_start LIMIT $${params.length}`,params)).rows;
        // An empty day has no payload and no pointer, so it passes through; every other day must resolve to one.
        const r2Start=performance.now();
        const rows=await resolveArchivedPayloads(found,this.objectStore,stats);
        const decodeStart=performance.now();
        const days=rows.map(a=>{
            const base={dayStart:new Date(a.day_start),status:a.status,fetchedAt:a.fetched_at,expectedSlots:a.expected_slots};
            if(a.status==='empty')return {...base,samples:[]};
            if(!hasPayload(a))throw new ArchiveReadError('Day record has neither a payload nor an archive pointer');
            return {...base,samples:decodeSamples({codec:a.codec!,axis:a.axis!,sha256:a.checksum!,data:a.payload,expectedSlots:a.expected_slots},
                {siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end)})};
        });
        if(stats){
            stats.dbMs+=r2Start-dbStart;
            stats.r2Ms+=decodeStart-r2Start;
            stats.decodeMs+=performance.now()-decodeStart;
            stats.r2Days+=found.filter(a=>!a.payload&&a.archive_object!==null).length;
        }
        return days;
    }

    /**
     * Solar samples of archived days for the phone's on-device layout detection: one read, decoding only the solar channel.
     * `changedSince` keeps days whose fetch is strictly newer (a sync watermark); days come oldest first, at most `limit`.
     */
    async readSolarDays(siteId:string,from:Date,end:Date,changedSince:Date|null,limit:number,stats?:HistoryReadStats):Promise<SolarHistoryDay[]> {
        return this.readArchivedDays(siteId,from,end,changedSince,limit,decodeDaySolar,stats);
    }

    /**
     * Flow samples (solar, load, grid, battery, battery SoC) of archived days for the phone's on-device history & bill pricing.
     * `changedSince` keeps days whose fetch is strictly newer (a sync watermark); days come oldest first, at most `limit`.
     */
    async readEnergyDays(siteId:string,from:Date,end:Date,changedSince:Date|null,limit:number,stats?:HistoryReadStats):Promise<EnergyHistoryDay[]> {
        return this.readArchivedDays(siteId,from,end,changedSince,limit,decodeDayFlows,stats);
    }

    /** A day record's status (`empty` when Tesla answered with no samples) and fetch time, for deciding whether Tesla's answer for it is final. */
    async getDayRecordState(siteId:string,start:Date):Promise<{status:DayRecordStatus|null;fetchedAt:Date|null}|null> {
        const row=(await this.pool.query<{status:DayRecordStatus|null;fetched_at:Date|null}>('SELECT status,fetched_at FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2',[siteId,start])).rows[0];
        return row?{status:row.status,fetchedAt:row.fetched_at}:null;
    }

    /**
     * Days neither a backfill nor import planning need fetch again: `empty` records
     * whose (latest) empty answer was requested after the day ended, older than the
     * gap-heal window (the age rule that makes a short day `gapped`, restarted when the
     * owner's Tesla access last came back).
     * A day with no record was never answered (or its fetch failed) and is fetched;
     * inside the window an empty day is retried like an `open` one.
     */
    async getSettledEmptyDays(siteId:string,from:Date,before:Date,now:Date):Promise<Date[]> {
        return (await this.getEmptyDays(siteId,from,before,now)).filter(d=>d.settled).map(d=>d.dayStart);
    }

    /**
     * Every empty day record starting in [from, before) with its check time, and whether
     * that answer is final (`getSettledEmptyDays`'s rule), so planning can skip settled
     * days and rotate retries of the rest by when they were last checked.
     */
    async getEmptyDays(siteId:string,from:Date,before:Date,now:Date):Promise<EmptyDayState[]> {
        const rows=(await this.pool.query<{day_start:Date;fetched_at:Date;settled:boolean}>(`SELECT a.day_start,a.fetched_at,
            ${SETTLED_EMPTY_ANSWER_SQL} AS settled
            FROM "EnergyDayArchive" a JOIN "Site" s ON s.id=a.site_id LEFT JOIN "User" u ON u.id=${siteConnectionUserSql()}
            WHERE a.site_id=$1 AND a.day_start >= $2 AND a.day_start < $3 AND a.status='empty'
            ORDER BY a.day_start`,[siteId,from,before,now,DAY_GAP_HEAL_DAYS])).rows;
        return rows.map(r=>({dayStart:new Date(r.day_start),fetchedAt:new Date(r.fetched_at),settled:r.settled}));
    }

    /**
     * What each stored day in [from, before) would serve, from row metadata only (no payload column, no
     * object-store read): the same rows `readEnergyDays` returns, oldest first, plus the revision and
     * payload checksum that change whenever the day's samples do, and whether an empty day is settled
     * (`getEmptyDays`' rule). `/days` builds its ETag from these.
     */
    async getDayVersions(siteId:string,from:Date,before:Date,now:Date):Promise<DayVersion[]> {
        const rows=(await this.pool.query<{day_start:Date;status:DayRecordStatus;fetched_at:Date|null;expected_slots:number;
            revision:string;payload_checksum:string|null;settled_empty:boolean}>(`SELECT a.day_start,a.status,a.fetched_at,a.expected_slots,
            a.revision,${checksumHexSql('payload_checksum','a.')} AS payload_checksum,(a.status='empty' AND ${SETTLED_EMPTY_ANSWER_SQL}) AS settled_empty
            FROM "EnergyDayArchive" a JOIN "Site" s ON s.id=a.site_id LEFT JOIN "User" u ON u.id=${siteConnectionUserSql()}
            WHERE a.site_id=$1 AND a.day_start >= $2 AND a.day_start < $3 AND a.status IS NOT NULL
            ORDER BY a.day_start`,[siteId,from,before,now,DAY_GAP_HEAL_DAYS])).rows;
        return rows.map(r=>({dayStart:new Date(r.day_start),status:r.status,fetchedAt:r.fetched_at?new Date(r.fetched_at):null,
            expectedSlots:r.expected_slots,revision:r.revision,payloadChecksum:r.payload_checksum,settledEmpty:r.settled_empty===true}));
    }

    /** Format 2: verify the lossless round trip, derive segments from the current tariff, then summaries, status and projections. */
    private prepareSamples(siteId:string,timezone:string,start:Date,end:Date,samples:EnergySample[],tariffs:Tariff[],fetchedAt:Date,now:Date,reachableSince:Date|null=null):PreparedDay {
        if(!tariffs.length)throw new Error('No current tariff');
        const archive=encodeDaySamples(samples,start,end,'brotli');
        const recovered=decodeDaySamples(archive,{siteId,start,end});
        deepStrictEqual(recovered,samples);
        const attribution=deriveDayAttribution(new Schedule(tariffs,timezone),Number(tariffs[0].id),start,end);
        const metadata=buildDayMetadataV3(recovered,attribution,start,end);
        const status=dayStatus({end,sampleCount:recovered.length,expectedSlots:archive.expectedSlots,now,reachableSince});
        const payloadChecksum=createHash('sha256').update(archive.data).digest('hex');
        const latest=buildLatestMetadata(recovered,{siteId,start,end,archiveChecksum:archive.sha256});
        return {archive,summaries:metadata.summaries,attributionComplete:metadata.attributionComplete,metadata,payloadChecksum,latest,record:{attribution,status,fetchedAt}};
    }

    /** Preserve the revision only when the persisted data itself verifies against the new content. */
    private async updateUnchangedDay(client: PoolClient, siteId: string, start: Date, day: PreparedDay): Promise<boolean> {
        const { archive, metadata, latest, payloadChecksum, record } = day;
        await client.query('SAVEPOINT compare_day');
        try {
            const result = await client.query(`
                UPDATE "EnergyDayArchive" SET fetched_at=$3,status=$4
                WHERE site_id=$1 AND day_start=$2 AND format_version=2 AND metadata_version=3
                    AND ${checksumHexSql('checksum')}=$5 AND ${checksumHexSql('metadata_checksum')}=$6
                    -- An archived day keeps no latest projection; its payload checksum still pins the samples.
                    AND (${checksumHexSql('latest_checksum')}=$7 OR latest_metadata IS NULL AND ${checksumHexSql('latest_checksum')} IS NULL AND archive_object IS NOT NULL)
                    AND ${checksumHexSql('payload_checksum')}=$8
                    AND (payload IS NULL AND archive_object IS NOT NULL OR encode(sha256(payload),'hex')=$8)
                    AND ${DAY_ATTRIBUTION_SQL()}=$9::jsonb
                    AND public.verify_compact_day_metadata(site_id,day_start,false)
                    AND CASE WHEN latest_metadata IS NULL THEN true ELSE public.verify_compact_latest_metadata(site_id,day_start) END
            `, [siteId,start,record.fetchedAt,record.status,archive.sha256,metadata.checksum,
                latest.checksum,payloadChecksum,JSON.stringify(record.attribution)]);
            return result.rowCount === 1;
        } catch (error) {
            if (!(error instanceof Error) || !/^(Day|Latest) metadata mismatch$/.test(error.message)) throw error;
            // A fresh Tesla snapshot can repair corrupt stored metadata or summary rows.
            await client.query('ROLLBACK TO SAVEPOINT compare_day');
            return false;
        }
    }

    /** Replace the sample payload and summaries with a new format-2 day revision. */
    private async replaceDay(client:PoolClient,siteId:string,start:Date,end:Date,sampleCount:number,day:PreparedDay,pointer?:ArchivePointer):Promise<string> {
        const {archive,summaries,attributionComplete,metadata,payloadChecksum,latest,record}=day;
        const revision = randomUUID();
        await client.query('DELETE FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2',[siteId,start]);
        // The timeline is shared by content (DayAttribution); an archived day keeps no latest projection.
        // Every checksum is written as hex and as its bytea twin (migration 20261201125931_day_checksums_bytea).
        await client.query(`INSERT INTO "EnergyDayArchive" (site_id,day_start,day_end,revision,format_version,codec,axis,checksum,payload,sample_count,expected_slots,attribution_complete,first_timestamp,last_timestamp,max_interior_gap_ms,metadata_checksum,metadata_version,latest_metadata,latest_checksum,payload_checksum,attribution_id,status,fetched_at,archive_bucket,archive_object,archive_offset,archive_length,
            checksum_bin,metadata_checksum_bin,latest_checksum_bin,payload_checksum_bin)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,public.intern_day_attribution($21::jsonb),$22,$23,$24,$25,$26,$27,
            ${hexToBinSql('$8')},${hexToBinSql('$16')},${hexToBinSql('$19')},${hexToBinSql('$20')})`,[siteId,start,end,revision,2,archive.codec,archive.axis,archive.sha256,pointer?null:archive.data,sampleCount,archive.expectedSlots,attributionComplete,metadata.first,metadata.last,metadata.maxInteriorGapMs,metadata.checksum,3,pointer?null:JSON.stringify(latest.data),pointer?null:latest.checksum,payloadChecksum,
            JSON.stringify(record.attribution),record.status,record.fetchedAt,
            pointer?.bucket??null,pointer?.object??null,pointer?.offset??null,pointer?.length??null]);
        // One statement for all of the day's summary rows.
        if(summaries.length) await client.query(`INSERT INTO "EnergyDaySummary" (site_id,day_start,revision,tariff_id,tariff_schedule_id,
            load_power,solar_power,grid_power,battery_power,sample_import_wh,sample_export_wh,sample_charge_wh,sample_discharge_wh,sample_count)
            VALUES ${summaries.map((_,i)=>`($1,$2,$3,${Array.from({length:11},(_,j)=>'$'+(4+i*11+j)).join(',')})`).join(',')}`,
            [siteId,start,revision,...summaries.flatMap(s=>[s.tariff_id,s.tariff_schedule_id,
                s.load_power,s.solar_power,s.grid_power,s.battery_power,s.sample_import_wh,s.sample_export_wh,s.sample_charge_wh,s.sample_discharge_wh,s.sample_count])]);
        return revision;
    }
}
