import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';

/*
 * The solar-analysis refresh end to end on a private local PostgreSQL (scripts/test-compact-history.sh),
 * with the real Wasm core, the archive in an in-memory object store and settled-year day files. Seeds
 * sites with 1, 3 and almost 9 years of 5-minute days and checks the cached path against the old
 * all-days `savings_evaluate`.
 */

const h = vi.hoisted(() => ({ pool: null as unknown as import('pg').Pool, objects: null as unknown }));
vi.mock('./db', () => ({
    pool: new Proxy({}, {
        get: (_target, key: string) => {
            const value = (h.pool as unknown as Record<string, unknown>)[key];
            return typeof value === 'function' ? value.bind(h.pool) : value;
        },
    }),
}));
vi.mock('./history-archive/config', async importOriginal => ({
    ...await importOriginal<typeof import('./history-archive/config')>(),
    objectStoreFromEnv: () => h.objects,
}));
vi.mock('./tariff-timeline-repo', async importOriginal => {
    const original = await importOriginal<typeof import('./tariff-timeline-repo')>();
    return { ...original, TariffTimelineRepo: class extends original.TariffTimelineRepo {
        override async getTimeline() { return timeline; }
    } };
});
vi.mock('./solar-layout-repo', () => ({ SolarLayoutRepo: class { getBySiteId = async () => null; } }));

import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight, parseSiteLocalDateToMidnight } from './date-utils';
import { archiveMonth, findArchiveCandidates } from './history-archive/archive-month';
import { buildYearFile, findYearFileCandidates } from './history-archive/day-year-files';
import { MemoryObjectStore } from './history-archive/memory-object-store';
import { readEnergyHistoryDays } from './history-day-reads';
import { CompactHistoryStore } from './prototypes/compact-history-store';
import { evaluateSavingsWasm, makeSavingsWasmInput } from './savings-wasm';
import { AnalysisYearLoader } from './solar-analysis-history';
import { refreshNextSolarAnalysis } from './solar-analysis-service';
import type { SiteTariffsTimelineResponse } from './tariff-contract';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../db-migrations/', import.meta.url);
const tz = 'America/Chicago';
const now = new Date('2026-11-25T18:00:00Z');
const BILLING_DAY = 17;

const window = (touName: string, buyRate: number, sellRate: number, fromHour: number, toHour: number) => ({
    touName, buyRate, sellRate, fromHour, fromMinute: 0, toHour, toMinute: 0,
});
const touPeriod = (periodId: number, name: string, from: string, to: string | null, peak: number, off: number) => ({
    periodId, tariffId: periodId * 10, name, version: 1, source: 'manual', startSource: null,
    effectiveFrom: from, effectiveTo: to, isCurrentToday: to === null, updatedBy: null,
    seasons: [
        { name: 'Summer', fromMonth: 6, toMonth: 9, fromDay: 1, toDay: 30,
            weekdayPeriods: [window('OFF_PEAK', off, 0.04, 0, 15), window('ON_PEAK', peak, 0.04, 15, 19), window('OFF_PEAK', off, 0.04, 19, 24)],
            weekendPeriods: [window('OFF_PEAK', off, 0.04, 0, 24)] },
        { name: 'Winter', fromMonth: 10, toMonth: 5, fromDay: 1, toDay: 31,
            weekdayPeriods: [window('OFF_PEAK', off * 0.9, 0.03, 0, 17), window('ON_PEAK', peak * 0.8, 0.03, 17, 20), window('OFF_PEAK', off * 0.9, 0.03, 20, 24)],
            weekendPeriods: [window('OFF_PEAK', off * 0.9, 0.03, 0, 24)] },
    ],
});
const timeline = {
    version: 2, siteId: 'harness', timezone: tz, currency: 'USD',
    periods: [
        touPeriod(1, 'TOU 2017', '2017-01-01', '2021-12-31', 0.24, 0.09),
        touPeriod(3, 'TOU 2022', '2022-01-01', null, 0.31, 0.12),
    ],
    referencePeriods: [{
        ...touPeriod(2, 'Fixed', '2018-06-01', null, 0.14, 0.14),
        seasons: [{ name: 'All', fromMonth: 1, toMonth: 12, fromDay: 1, toDay: 31,
            weekdayPeriods: [window('OFF_PEAK', 0.14, 0.05, 0, 24)], weekendPeriods: [window('OFF_PEAK', 0.14, 0.05, 0, 24)] }],
    }],
    estimates: null,
    battery: { nameplateEnergyWh: 13_500, nameplatePowerW: 5_000, backupReservePercent: 20 },
    systemCosts: { siteInstalled: '2017-12-01', solar: { installDate: '2017-12-01', price: 21_000, incentives: 0, taxCreditPercent: 30 },
        powerwall: { price: 11_000, incentives: 1_000, taxCreditPercent: 26 } },
    reattribution: null,
    holidayDates: ['2026-01-01', '2026-05-25', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25', '2027-01-01'],
    teslaSync: { latestTariffId: null, latestTariffName: null, latestUpdatedAt: null, activeManualUpdatedAt: null,
        differsFromActiveManual: false, syncAvailable: false, syncUnavailableReason: null, lastSync: null },
} as unknown as SiteTariffsTimelineResponse;

/** Deterministic noise in [0, 1). */
function noise(seed: number): number {
    const x = Math.sin(seed * 12.9898) * 43758.5453;
    return x - Math.floor(x);
}

/** A plausible day: seasonal solar with clouds, an evening peak and, from `batteryFrom`, a Powerwall. */
function samplesFor(siteId: string, day: Date, dayIndex: number, batteryFrom: Date, variant = 0) {
    const end = addDaysInSiteTimezone(day, 1, tz);
    const doy = Number(formatSiteDate(day, tz).slice(5, 7)) * 30.4;
    const season = 0.55 + 0.45 * Math.sin(((doy - 80) / 365) * 2 * Math.PI);
    const clouds = 0.35 + 0.65 * noise(dayIndex * 7 + variant);
    const offset = +parseSiteLocalDateToMidnight(formatSiteDate(day, tz), tz) - +day;
    const rows = [];
    let soc = 40;
    for (let t = +day; t < +end; t += 300000) {
        const hour = ((t - +day - offset) / 3600000 + 24) % 24;
        const solar = Math.max(0, 7200 * season * clouds * Math.sin((Math.PI * (hour - 6)) / 13)) * (0.9 + 0.2 * noise(t / 1000));
        const load = 550 + 900 * noise(t / 777 + variant) + (hour >= 17 && hour < 21 ? 1900 : 0);
        let battery = 0;
        if (day >= batteryFrom) {
            if (solar > load && soc < 100) battery = -Math.min(solar - load, 5000);
            else if (hour >= 15 && soc > 20) battery = Math.min(load - solar, 5000);
            soc = Math.min(100, Math.max(20, soc - battery / 13500 * 100 / 12));
        }
        rows.push({ site_id: siteId, timestamp: new Date(t), tariff_id: 1, tariff_schedule_id: 2,
            load_power: Math.round(load), solar_power: Math.round(solar), grid_power: Math.round(load - solar - battery),
            battery_power: Math.round(battery), battery_soc: day >= batteryFrom ? Math.round(soc) : null });
    }
    // Every 41st day lost its middle hour.
    return dayIndex % 41 === 0 ? rows.filter((_, i) => i < 140 || i > 152) : rows;
}

describe.skipIf(!socket || !existsSync('wasm/pwusage-core.wasm'))('solar analysis refresh on private local PostgreSQL', { timeout: 1_800_000 }, () => {
    let pool: Pool;
    let admin: Pool;
    let objects: MemoryObjectStore;
    let store: CompactHistoryStore;
    const database = `solar_analysis_test_${randomUUID().replaceAll('-', '')}`;
    const sites = { y1: '2025-11-20', y3: '2023-11-20', y8: '2018-03-10' } as const;
    const batteryFrom = parseSiteLocalDateToMidnight('2019-06-12', tz);
    const timings: Record<string, Record<string, number>> = {};
    const today = getSiteMidnight(now, tz);

    async function seed(siteId: string, from: string) {
        let day = parseSiteLocalDateToMidnight(from, tz);
        for (let index = 0; +day <= +today; index++, day = addDaysInSiteTimezone(day, 1, tz)) {
            if (index % 97 === 50) continue; // a missing day now and then
            const dayEnd = addDaysInSiteTimezone(day, 1, tz);
            const fetchedAt = new Date(Math.min(+dayEnd + 3_600_000, +now));
            const samples = samplesFor(siteId, day, index, batteryFrom).filter(s => s.timestamp <= now);
            const result = await store.writeDay(siteId, day, samples, fetchedAt, now);
            if (result.status !== 'written') throw new Error(`Seed ${siteId} ${formatSiteDate(day, tz)}: ${result.status}`);
        }
    }

    async function archiveAndBuildYearFiles() {
        for (;;) {
            const candidates = await findArchiveCandidates(pool, now, { limit: 200, siteIds: null });
            if (!candidates.length) break;
            for (const c of candidates) await archiveMonth({ store, objects, prefix: '' }, c);
        }
        for (const c of await findYearFileCandidates(pool, now, { limit: 50, siteIds: null, bucket: objects.bucket })) {
            const built = await buildYearFile({ pool, store, objects, prefix: '', now }, c);
            if (built.status !== 'written') throw new Error(`Year file ${c.siteId} ${c.year}: ${built.status}`);
        }
    }

    /** Claims `siteId` (and only it) and runs one refresh; returns the logged event and its fields. */
    async function refreshOnce(siteId: string) {
        await pool.query(`UPDATE "SolarAnalysisSnapshot" SET next_check_at = CASE WHEN site_id = $1
            THEN now() - interval '1 second' ELSE now() + interval '1 day' END, lease_until = NULL`, [siteId]);
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        try {
            expect(await refreshNextSolarAnalysis(now)).toBe(true);
            const event = info.mock.calls.find(([name]) => name === 'solar-analysis.refresh' || name === 'solar-analysis.checkpoint');
            return { event: event?.[0] as string, fields: (event?.[1] ?? {}) as Record<string, number> };
        } finally {
            info.mockRestore();
        }
    }

    async function snapshot(siteId: string) {
        const { rows } = await pool.query<{ result: { savings: unknown; savingsUnavailable: string | null } | null; savings_cycles: unknown }>(
            'SELECT result, savings_cycles FROM "SolarAnalysisSnapshot" WHERE site_id = $1', [siteId]);
        return rows[0];
    }

    /** The old path: every day in one read, then one `savings_evaluate` over all of them. */
    async function allDaysSavings(siteId: string) {
        const started = performance.now();
        const { rows: [history] } = await pool.query<{ first: Date; days: number }>(`SELECT min(day_start) FILTER
            (WHERE sample_count > 0) AS first, count(*)::int AS days FROM "EnergyDayArchive" WHERE site_id = $1 AND status IS NOT NULL`, [siteId]);
        const days = await readEnergyHistoryDays({
            siteId, timeZone: tz, from: history.first, end: addDaysInSiteTimezone(today, 1, tz), changedSince: null, limit: history.days,
        });
        const readMs = performance.now() - started;
        const savingsStarted = performance.now();
        const savings = await evaluateSavingsWasm(makeSavingsWasmInput(days, timeline, BILLING_DAY, now));
        return { savings, readMs, savingsMs: performance.now() - savingsStarted, totalMs: performance.now() - started };
    }

    beforeAll(async () => {
        if (!socket || !/^\/(?:private\/)?tmp\/compact-energy-pg-[A-Za-z0-9-]+$/.test(socket)
            || (statSync(socket).mode & 0o777) !== 0o700) throw new Error('Unsafe integration socket');
        admin = new Pool({ host: socket, port: 55439, database: 'postgres', user: process.env.USER });
        await admin.query(`CREATE DATABASE ${database}`);
        pool = new Pool({ host: socket, port: 55439, database, user: process.env.USER, max: 5 });
        h.pool = pool;
        objects = new MemoryObjectStore('test-bucket');
        h.objects = objects;
        store = new CompactHistoryStore(pool, 15000, undefined, objects);
        const ids = Object.keys(sites);
        await pool.query(`DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            END $$;
            CREATE TABLE "Site" (id text PRIMARY KEY, timezone text NOT NULL, billing_start_day int);
            CREATE TABLE "Tariff" (id int PRIMARY KEY, site_id text, name text, updated timestamptz, is_current boolean NOT NULL DEFAULT true);
            CREATE TABLE "TariffSeason" (id int PRIMARY KEY, tariff_id int, name text, from_month int, from_day int,
                to_month int, to_day int, buy_rate float8, sell_rate float8);
            CREATE TABLE "TariffSchedule" (id int PRIMARY KEY, season_id int, name text, buy_rate float8, sell_rate float8,
                from_day_of_week int, to_day_of_week int, from_hour int, to_hour int, from_minute int, to_minute int);
            CREATE TABLE "EnergyData" (site_id text, timestamp timestamptz, tariff_id int, tariff_schedule_id int,
                load_power float8, solar_power float8, grid_power float8, battery_power float8, battery_soc float8,
                PRIMARY KEY (site_id,timestamp));`);
        for (const [n, id] of ids.entries()) {
            await pool.query(`INSERT INTO "Site" VALUES ($1, $2, $3)`, [id, tz, BILLING_DAY]);
            await pool.query(`INSERT INTO "Tariff" VALUES ($1, $2, 'Utility', now())`, [n + 1, id]);
            await pool.query(`INSERT INTO "TariffSeason" VALUES ($1, $1, 'All', 1, 1, 12, 31, .3, .04)`, [n + 1]);
            await pool.query(`INSERT INTO "TariffSchedule" VALUES ($1, $2, 'Standard', .3, .04, 0, 6, 0, 24, 0, 0)`, [n + 100, n + 1]);
        }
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
            '_compact_day_range_verification.sql', '_history_archive_r2.sql', '_day_year_files.sql', '_day_row_footprint.sql',
            '_day_checksums_bytea.sql', '_day_checksums_binary_writers.sql', '_solar_analysis_snapshot.sql', '_solar_analysis_health_years.sql',
            '_history_backfill.sql', '_solar_analysis_savings_cycles.sql']) {
            const f = files.find(n => n.endsWith(suffix));
            if (!f) throw new Error(`Missing migration ${suffix}`);
            await apply(f);
        }
        const seedStarted = performance.now();
        for (const [id, from] of Object.entries(sites)) await seed(id, from);
        await archiveAndBuildYearFiles();
        for (const id of ids) await pool.query(`INSERT INTO "SolarAnalysisSnapshot" (site_id) VALUES ($1)`, [id]);
        timings.seed = { ms: Math.round(performance.now() - seedStarted) };
    }, 1_800_000);
    beforeEach(() => {
        delete process.env.SOLAR_ANALYSIS_WORK_BUDGET_MS;
    });
    afterAll(async () => {
        delete process.env.SOLAR_ANALYSIS_WORK_BUDGET_MS;
        // vitest.setup mutes the console; SOLAR_ANALYSIS_TIMINGS_FILE keeps the measured timings.
        if (process.env.SOLAR_ANALYSIS_TIMINGS_FILE) writeFileSync(process.env.SOLAR_ANALYSIS_TIMINGS_FILE, JSON.stringify(timings, null, 1));
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });

    it('reads a settled year from its year file exactly as the day reader does', async () => {
        const end = addDaysInSiteTimezone(today, 1, tz);
        const from = parseSiteLocalDateToMidnight(sites.y8, tz);
        const withFiles = new AnalysisYearLoader({ pool, siteId: 'y8', timeZone: tz, from, end, now, objects });
        const readerOnly = new AnalysisYearLoader({ pool, siteId: 'y8', timeZone: tz, from, end, now, objects: null });
        // Compared as the JSON the core receives: a file has no -0 (the reader can round -0.004 to -0).
        for (const year of [2018, 2021, 2025]) {
            expect(JSON.stringify(await withFiles.year(year))).toBe(JSON.stringify(await readerOnly.year(year)));
        }
        expect(withFiles.stats).toMatchObject({ yearFileLoads: 3, yearReaderLoads: 0 });
        expect(readerOnly.stats).toMatchObject({ yearFileLoads: 0, yearReaderLoads: 3 });
    });

    it.each(Object.keys(sites))('publishes exactly the all-days Savings for %s', async siteId => {
        const old = await allDaysSavings(siteId);
        const cold = await refreshOnce(siteId);
        expect(cold.event).toBe('solar-analysis.refresh');
        expect((await snapshot(siteId)).result?.savings).toEqual(old.savings);
        expect(cold.fields.savingsCyclesCached).toBe(0);
        expect(cold.fields.savingsCyclesComputed).toBe(cold.fields.savingsCyclesTotal);

        // Force a refresh with unchanged input digests to exercise cache reuse.
        await pool.query(`UPDATE "SolarAnalysisSnapshot" SET revision = NULL WHERE site_id = $1`, [siteId]);
        const warm = await refreshOnce(siteId);
        expect(warm.fields).toMatchObject({ savingsCyclesComputed: 0, yearLoads: 0 });
        expect((await snapshot(siteId)).result?.savings).toEqual(old.savings);
        timings[siteId] = {
            oldReadMs: Math.round(old.readMs), oldSavingsMs: Math.round(old.savingsMs), oldTotalMs: Math.round(old.totalMs),
            coldMs: Math.round(cold.fields.durationMs), coldSavingsMs: Math.round(cold.fields.savingsMs),
            coldYearFileLoads: cold.fields.yearFileLoads, coldReaderLoads: cold.fields.yearReaderLoads,
            warmMs: Math.round(warm.fields.durationMs), cycles: cold.fields.savingsCyclesTotal,
            cacheBytes: (await pool.query<{ n: number }>(
                `SELECT octet_length(savings_cycles::text) AS n FROM "SolarAnalysisSnapshot" WHERE site_id = $1`, [siteId])).rows[0].n,
        };
    });

    it('re-prices only what a one-day change touches, reading only the changed year', async () => {
        await refreshOnce('y8');
        const day = parseSiteLocalDateToMidnight('2021-07-14', tz);
        const index = Math.round((+day - +parseSiteLocalDateToMidnight(sites.y8, tz)) / 86_400_000);
        const changed = await store.writeDay('y8', day, samplesFor('y8', day, index, batteryFrom, 1), now, now);
        expect(changed.status).toBe('written');
        const old = await allDaysSavings('y8');

        const after = await refreshOnce('y8');
        expect(after.event).toBe('solar-analysis.refresh');
        expect((await snapshot('y8')).result?.savings).toEqual(old.savings);
        // 2021's year file no longer matches its rows, so 2021 comes from the day reader.
        expect(after.fields).toMatchObject({ yearLoads: 1, yearReaderLoads: 1, yearFileLoads: 0 });
        expect(after.fields.savingsCyclesComputed).toBeGreaterThanOrEqual(1);
        expect(after.fields.savingsCyclesComputed).toBeLessThan(after.fields.savingsCyclesTotal);
        expect(after.fields.savingsCyclesCached).toBe(after.fields.savingsCyclesTotal - after.fields.savingsCyclesComputed);
        timings.oneDayChange = {
            ms: Math.round(after.fields.durationMs), cyclesComputed: after.fields.savingsCyclesComputed,
            cyclesCached: after.fields.savingsCyclesCached, yearLoads: after.fields.yearLoads,
            oldTotalMs: Math.round(old.totalMs),
        };
    });

    it('checkpoints within its budget and resumes to the same result', async () => {
        await pool.query(`UPDATE "SolarAnalysisSnapshot" SET revision = NULL, result = NULL, savings_cycles = NULL WHERE site_id = 'y8'`);
        const old = await allDaysSavings('y8');
        process.env.SOLAR_ANALYSIS_WORK_BUDGET_MS = '1';
        const events: string[] = [];
        const computed: number[] = [];
        let total = 0;
        for (let run = 0; run < 30; run++) {
            const { event, fields } = await refreshOnce('y8');
            events.push(event);
            computed.push(fields.savingsCyclesComputed);
            total = fields.savingsCyclesTotal;
            if (event === 'solar-analysis.refresh') break;
            // A checkpoint never publishes.
            expect((await snapshot('y8')).result).toBeNull();
        }
        expect(events.at(-1)).toBe('solar-analysis.refresh');
        expect(events.length).toBeGreaterThan(5);
        // Each cycle was priced exactly once across the invocations.
        expect(computed.reduce((a, b) => a + b, 0)).toBe(total);
        expect((await snapshot('y8')).result?.savings).toEqual(old.savings);
        timings.budgetResume = { invocations: events.length, maxCyclesPerInvocation: Math.max(...computed) };
    });
});
