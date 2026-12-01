import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { Pool } from 'pg';
import { formatSiteDate, parseSiteLocalDateToMidnight } from './date-utils';
import type { DayYearFileBody } from './day-year-files-contract';
import { checksumHexSql } from './history-archive/checksum-columns';
import { readCurrentYearFiles, type DayYearFileRow } from './history-archive/day-year-files';
import type { ArchiveObjectStore } from './history-archive/object-store';
import { readEnergyHistoryDays } from './history-day-reads';
import { historyReadStatsFields, newHistoryReadStats, type HistoryReadStats } from './history-read-stats';
import { errorFields, logEvent } from './observability';
import { flowDayInput, type FlowDayInput } from './savings-wasm';

/*
 * Day reads for the solar-analysis refresh: a digest per site-local month (the cache keys), and a loader
 * that reads a year at a time, from its year day file when one matches the year's rows, else from the
 * day reader. Design: docs/superpowers/specs/2026-12-01-solar-analysis-checkpoints-design.md.
 */

/** A leap year plus slack: the read limit for one site-year. */
const MAX_YEAR_DAYS = 370;
/** Years kept in memory: a cycle that crosses Jan 1 needs two. */
const LOADED_YEARS = 2;

/**
 * One md5 per site-local month (`YYYY-MM`) over the rows the analysis reads in `[from, end)`: day start, status,
 * slot count, payload checksum (the samples) and fetch time. Row metadata only, about 100 rows for 8 years.
 */
export async function readMonthDigests(
    pool: Pool, siteId: string, timeZone: string, from: Date, end: Date,
): Promise<Map<string, string>> {
    const { rows } = await pool.query<{ month: string; digest: string }>(`
        SELECT to_char(a.day_start AT TIME ZONE $2, 'YYYY-MM') AS month,
            md5(string_agg((extract(epoch FROM a.day_start) * 1000)::bigint::text || '|' || a.status || '|'
                || a.expected_slots::text || '|'
                || coalesce(${checksumHexSql('payload_checksum', 'a.')}, ${checksumHexSql('checksum', 'a.')}, a.revision::text) || '|'
                || coalesce(((extract(epoch FROM a.fetched_at) * 1000)::bigint)::text, ''),
                ',' ORDER BY a.day_start)) AS digest
        FROM "EnergyDayArchive" a
        WHERE a.site_id = $1 AND a.status IS NOT NULL AND a.day_start >= $3 AND a.day_start < $4
        GROUP BY 1 ORDER BY 1
    `, [siteId, timeZone, from, end]);
    return new Map(rows.map(row => [row.month, row.digest]));
}

/** Site-local `YYYY-MM` months touched by `[start, end)`, oldest first. */
export function monthsBetween(start: Date, end: Date, timeZone: string): string[] {
    const first = formatSiteDate(start, timeZone).slice(0, 7);
    const last = formatSiteDate(new Date(+end - 1), timeZone).slice(0, 7);
    const months: string[] = [];
    let [year, month] = first.split('-').map(Number);
    for (let label = first; label <= last; label = `${year}-${String(month).padStart(2, '0')}`) {
        months.push(label);
        month += 1;
        if (month > 12) { month = 1; year += 1; }
    }
    return months;
}

/** The digests of the months touched by `[start, end)` (empty months give null), as one cache-key part. */
export function digestsBetween(digests: Map<string, string>, start: Date, end: Date, timeZone: string): (string | null)[] {
    return monthsBetween(start, end, timeZone).map(month => digests.get(month) ?? null);
}

export interface YearLoadStats {
    yearLoads: number;
    yearFileLoads: number;
    yearFileBytes: number;
    yearFileMs: number;
    yearFileFallbacks: number;
    yearReaderLoads: number;
    yearReaderMs: number;
    reader: HistoryReadStats;
}

export function yearLoadStatsFields(stats: YearLoadStats) {
    const { reader, ...rest } = stats;
    return { ...rest, ...historyReadStatsFields(reader) };
}

/** Reads the analysed days (`[from, end)`) a site-local year at a time and keeps the last two years loaded. */
export class AnalysisYearLoader {
    readonly stats: YearLoadStats = {
        yearLoads: 0, yearFileLoads: 0, yearFileBytes: 0, yearFileMs: 0, yearFileFallbacks: 0,
        yearReaderLoads: 0, yearReaderMs: 0, reader: newHistoryReadStats(),
    };
    private readonly loaded = new Map<number, Promise<FlowDayInput[]>>();
    private files: Promise<Map<number, DayYearFileRow>> | null = null;

    constructor(private readonly o: {
        pool: Pool;
        siteId: string;
        timeZone: string;
        from: Date;
        end: Date;
        now: Date;
        /** R2, when configured: settled years come from their year day files. */
        objects: ArchiveObjectStore | null;
    }) {}

    /** Every analysed day starting in `[start, end)`, oldest first. */
    async days(start: Date, end: Date): Promise<FlowDayInput[]> {
        const lo = +start / 1000;
        const hi = +end / 1000;
        const firstYear = Number(formatSiteDate(start, this.o.timeZone).slice(0, 4));
        const lastYear = Number(formatSiteDate(new Date(+end - 1), this.o.timeZone).slice(0, 4));
        const days: FlowDayInput[] = [];
        for (let year = firstYear; year <= lastYear; year++) {
            for (const day of await this.year(year)) if (day.dayStart >= lo && day.dayStart < hi) days.push(day);
        }
        return days;
    }

    /** One site-local year's analysed days, oldest first. */
    year(year: number): Promise<FlowDayInput[]> {
        const existing = this.loaded.get(year);
        if (existing) {
            this.loaded.delete(year);
            this.loaded.set(year, existing);
            return existing;
        }
        const load = this.load(year);
        this.loaded.set(year, load);
        while (this.loaded.size > LOADED_YEARS) this.loaded.delete(this.loaded.keys().next().value as number);
        load.catch(() => this.loaded.delete(year));
        return load;
    }

    private async load(year: number): Promise<FlowDayInput[]> {
        this.stats.yearLoads++;
        const yearStart = parseSiteLocalDateToMidnight(`${year}-01-01`, this.o.timeZone);
        const yearEnd = parseSiteLocalDateToMidnight(`${year + 1}-01-01`, this.o.timeZone);
        const from = new Date(Math.max(+yearStart, +this.o.from));
        const end = new Date(Math.min(+yearEnd, +this.o.end));
        if (from >= end) return [];
        const file = (await this.yearFiles()).get(year);
        if (file && this.o.objects) {
            const started = performance.now();
            try {
                const days = await this.readYearFile(this.o.objects, file, year, from, end);
                this.stats.yearFileLoads++;
                this.stats.yearFileBytes += file.bytes;
                this.stats.yearFileMs += performance.now() - started;
                return days;
            } catch (error) {
                this.stats.yearFileFallbacks++;
                logEvent('warn', 'solar-analysis.year-file-fallback', {
                    siteId: this.o.siteId, year, objectKey: file.objectKey, error: errorFields(error),
                });
            }
        }
        const started = performance.now();
        const days = await readEnergyHistoryDays({
            siteId: this.o.siteId, timeZone: this.o.timeZone, from, end, changedSince: null, limit: MAX_YEAR_DAYS,
            stats: this.stats.reader,
        });
        this.stats.yearReaderLoads++;
        this.stats.yearReaderMs += performance.now() - started;
        return days.map(day => flowDayInput(day, this.o.timeZone));
    }

    private yearFiles(): Promise<Map<number, DayYearFileRow>> {
        if (!this.o.objects) return Promise.resolve(new Map());
        const objects = this.o.objects;
        this.files ??= readCurrentYearFiles(this.o.pool, this.o.siteId, objects.bucket, this.o.now)
            .then(rows => new Map(rows.map(row => [row.year, row])))
            .catch((error: unknown) => {
                logEvent('warn', 'solar-analysis.year-files-unavailable', { siteId: this.o.siteId, error: errorFields(error) });
                return new Map();
            });
        return this.files;
    }

    private async readYearFile(
        objects: ArchiveObjectStore, file: DayYearFileRow, year: number, from: Date, end: Date,
    ): Promise<FlowDayInput[]> {
        const bytes = await objects.getRange(file.objectKey, 0, file.bytes);
        if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('Year file checksum mismatch');
        const body = JSON.parse(gunzipSync(bytes).toString('utf8')) as DayYearFileBody;
        if (body.version !== 1 || body.year !== year || body.timeZone !== this.o.timeZone) throw new Error('Unexpected year file body');
        const days: FlowDayInput[] = [];
        for (const record of body.days) {
            const dayStart = Date.parse(record.dayStart);
            if (dayStart < +from || dayStart >= +end) continue;
            const { solarWh, loadWh, gridWh, batteryWh, batterySoc } = record;
            if (!solarWh || !loadWh || !gridWh || !batteryWh || !batterySoc) throw new Error('Year file day without flow slots');
            days.push({ day: record.day, dayStart: dayStart / 1000, solarWh, loadWh, gridWh, batteryWh, batterySoc });
        }
        return days;
    }
}
