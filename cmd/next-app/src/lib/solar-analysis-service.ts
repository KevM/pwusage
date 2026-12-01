import { createHash } from 'node:crypto';
import { pool } from './db';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight } from './date-utils';
import { checkIoDeadline, withIoDeadline } from './io-deadline';
import { historyReadStatsFields, newHistoryReadStats } from './history-read-stats';
import { errorFields, logEvent } from './observability';
import { HAS_SAMPLES_SQL, type EnergyHistoryDay } from './prototypes/compact-history-store';
import { PWUsageCoreWasmError } from './pwusage-core-wasm';
import { evaluateSavingsWasm, makeSavingsWasmInput } from './savings-wasm';
import { readEnergyDaysWithSettledCache } from './settled-solar-archive-cache';
import type { SolarAnalysisSnapshot } from './solar-analysis-contract';
import { claimSolarAnalysis, finishSolarAnalysis, type SolarAnalysisClaim } from './solar-analysis-repo';
import { refreshSolarAnalysisWeather, weatherLocation } from './solar-analysis-weather';
import {
    finishSolarHealthWasm,
    evaluateSolarHealthYearWasm,
    makeSolarHealthFinishWasmInput,
    makeSolarHealthYearWasmInput,
    type SolarHealthWeather,
    type SolarHealthYearCache,
    type SolarHealthYearCacheEntry,
    type SolarHealthYearOutput,
} from './solar-health-wasm';
import type { SiteSolarLayoutRow } from './solar-layout-repo';
import { SolarLayoutRepo } from './solar-layout-repo';
import { TariffTimelineRepo } from './tariff-timeline-repo';

const MODEL_VERSION = 1;
const HEALTH_YEAR_CACHE_VERSION = 1;
const RECHECK_SECONDS = 3600;
const RETRY_SECONDS = 900;
const CHECKPOINT_RETRY_SECONDS = 10;
const HEALTH_YEAR_BUDGET_MS = 20_000;

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

function hashValue(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function computeYearCacheKey(
    year: number,
    yearDays: EnergyHistoryDay[],
    layout: SiteSolarLayoutRow,
    timeZone: string,
    weather: SolarHealthWeather | null,
): string {
    const prefix = `${year}-`;
    const snowDays = weather?.snowDays.filter(day => day.startsWith(prefix)).sort() ?? [];
    const dayDigests = yearDays.map(day => [
        day.dayStart.toISOString(),
        day.status,
        day.fetchedAt?.toISOString() ?? null,
        day.samples.length,
    ]);
    return hashValue([
        HEALTH_YEAR_CACHE_VERSION,
        year,
        timeZone,
        layout.latitude,
        layout.longitude,
        layout.result,
        layout.manualLayout,
        snowDays,
        dayDigests,
    ]);
}

function groupDaysByYear(days: EnergyHistoryDay[], timeZone: string): Array<[number, EnergyHistoryDay[]]> {
    const byYear = new Map<number, EnergyHistoryDay[]>();
    for (const day of days) {
        const year = Number(formatSiteDate(day.dayStart, timeZone).slice(0, 4));
        const list = byYear.get(year);
        if (list) list.push(day);
        else byYear.set(year, [day]);
    }
    return [...byYear.entries()].sort((a, b) => a[0] - b[0]);
}

type IncrementalHealthResult =
    | {
        complete: false;
        healthYears: SolarHealthYearCache;
        computedYears: number;
        cachedYears: number;
        totalYears: number;
    }
    | {
        complete: true;
        solarHealth: Awaited<ReturnType<typeof finishSolarHealthWasm>> | null;
        unavailable: 'no_layout' | 'no_history' | null;
        healthYears: SolarHealthYearCache;
        computedYears: number;
        cachedYears: number;
        totalYears: number;
    };

async function evaluateSolarHealthIncremental(params: {
    days: EnergyHistoryDay[];
    layout: SiteSolarLayoutRow;
    timeZone: string;
    now: Date;
    weather: SolarHealthWeather | null;
    existingCache: SolarHealthYearCache | null;
    started: number;
}): Promise<IncrementalHealthResult> {
    const { days, layout, timeZone, now, weather, existingCache, started } = params;
    const yearEntries = groupDaysByYear(days, timeZone);
    const nextCache: Record<string, SolarHealthYearCacheEntry> = {};
    const outputs: SolarHealthYearOutput[] = [];
    let computedYears = 0;
    let cachedYears = 0;

    for (let index = 0; index < yearEntries.length; index++) {
        const [year, yearDays] = yearEntries[index];
        const keyStr = String(year);
        const yearKey = computeYearCacheKey(year, yearDays, layout, timeZone, weather);
        const cached = existingCache?.years?.[keyStr];
        if (cached && cached.key === yearKey) {
            nextCache[keyStr] = cached;
            outputs.push(cached.output);
            cachedYears++;
            continue;
        }
        if (computedYears > 0 && performance.now() - started >= HEALTH_YEAR_BUDGET_MS) {
            for (let rest = index; rest < yearEntries.length; rest++) {
                const [restYear, restDays] = yearEntries[rest];
                const restKeyStr = String(restYear);
                const restCached = existingCache?.years?.[restKeyStr];
                if (restCached && restCached.key === computeYearCacheKey(restYear, restDays, layout, timeZone, weather)) {
                    nextCache[restKeyStr] = restCached;
                }
            }
            return {
                complete: false,
                healthYears: { years: nextCache },
                computedYears,
                cachedYears,
                totalYears: yearEntries.length,
            };
        }
        checkIoDeadline();
        await yieldToEventLoop();
        try {
            const output = await evaluateSolarHealthYearWasm(
                makeSolarHealthYearWasmInput(year, yearDays, layout, timeZone, weather ?? undefined),
            );
            nextCache[keyStr] = { key: yearKey, output };
            outputs.push(output);
            computedYears++;
        } catch (error) {
            if (!(error instanceof PWUsageCoreWasmError)) throw error;
            if (error.code === 'no_solar_reference') {
                return {
                    complete: true,
                    solarHealth: null,
                    unavailable: 'no_layout',
                    healthYears: { years: nextCache },
                    computedYears,
                    cachedYears,
                    totalYears: yearEntries.length,
                };
            }
            if (error.code === 'no_history') {
                continue;
            }
            throw error;
        }
    }

    if (!outputs.length) {
        return {
            complete: true,
            solarHealth: null,
            unavailable: 'no_history',
            healthYears: { years: nextCache },
            computedYears,
            cachedYears,
            totalYears: yearEntries.length,
        };
    }

    checkIoDeadline();
    try {
        const solarHealth = await finishSolarHealthWasm(
            makeSolarHealthFinishWasmInput(outputs, layout, timeZone, now, weather ?? undefined),
        );
        return {
            complete: true,
            solarHealth,
            unavailable: null,
            healthYears: { years: nextCache },
            computedYears,
            cachedYears,
            totalYears: yearEntries.length,
        };
    } catch (error) {
        if (!(error instanceof PWUsageCoreWasmError)) throw error;
        if (error.code === 'no_solar_reference') {
            return {
                complete: true,
                solarHealth: null,
                unavailable: 'no_layout',
                healthYears: { years: nextCache },
                computedYears,
                cachedYears,
                totalYears: yearEntries.length,
            };
        }
        if (error.code === 'no_history') {
            return {
                complete: true,
                solarHealth: null,
                unavailable: 'no_history',
                healthYears: { years: nextCache },
                computedYears,
                cachedYears,
                totalYears: yearEntries.length,
            };
        }
        throw error;
    }
}

async function readInputs(siteId: string, now: Date) {
    const [{ rows }, layout, timeline] = await Promise.all([
        pool.query<{ billing_start_day: number | null; first: Date | null; last: Date | null; revision: string; days: number }>(`
            SELECT s.billing_start_day, min(a.day_start) FILTER (WHERE ${HAS_SAMPLES_SQL('a.')}) AS first,
                max(a.day_start) FILTER (WHERE ${HAS_SAMPLES_SQL('a.')}) AS last,
                count(a.day_start)::int AS days,
                md5(coalesce(string_agg(a.day_start::text || ':' || a.revision || ':' || a.status,
                    ',' ORDER BY a.day_start), '')) AS revision
            FROM "Site" s LEFT JOIN "EnergyDayArchive" a ON a.site_id = s.id AND a.status IS NOT NULL
            WHERE s.id = $1 GROUP BY s.id
        `, [siteId]),
        new SolarLayoutRepo().getBySiteId(siteId),
        new TariffTimelineRepo().getTimeline(siteId, null),
    ]);
    const history = rows[0];
    if (!history) throw new Error('Missing solar analysis site');
    const day = formatSiteDate(now, timeline.timezone);
    const revision = hashValue([
        MODEL_VERSION, day, history.revision, history.billing_start_day, timeline.timezone, timeline.currency,
        timeline.periods, timeline.referencePeriods, timeline.battery, timeline.systemCosts, timeline.holidayDates,
        timeline.reattribution?.status, layout?.latitude, layout?.longitude, layout?.result, layout?.manualLayout,
    ]);
    return { history, layout, timeline, revision };
}

async function refresh(claim: SolarAnalysisClaim, now: Date) {
    const siteId = claim.site_id;
    const started = performance.now();
    const { history, layout, timeline, revision } = await readInputs(siteId, now);
    if (claim.revision === revision) {
        await finishSolarAnalysis(claim, RECHECK_SECONDS);
        return;
    }

    const timeZone = timeline.timezone;
    const daysStart = performance.now();
    const readStats = newHistoryReadStats();
    const days = history.first && history.last ? await readEnergyDaysWithSettledCache({
        siteId, timeZone, from: history.first, end: addDaysInSiteTimezone(getSiteMidnight(now, timeZone), 1, timeZone),
        changedSince: null, limit: history.days, now, stats: readStats,
    }) : [];
    const daysReadMs = performance.now() - daysStart;
    const readFields = historyReadStatsFields(readStats);
    const first = days.find(day => day.samples.length > 0);
    const last = days.findLast(day => day.samples.length > 0);
    const result: SolarAnalysisSnapshot = {
        computedAt: now.toISOString(),
        historyFrom: first ? formatSiteDate(first.dayStart, timeZone) : null,
        historyThrough: last ? formatSiteDate(last.dayStart, timeZone) : null,
        weatherFrom: null, weatherThrough: null, weatherComplete: null,
        currency: timeline.currency,
        solarHealth: null, solarHealthUnavailable: null,
        savings: null, savingsUnavailable: null,
    };
    let weather = claim.weather;
    let weatherComplete = true;
    let weatherRequests = 0;
    let weatherMs = 0;
    let healthMs = 0;
    let computedYears = 0;
    let cachedYears = 0;
    let totalYears = 0;
    let healthYears = claim.health_years;

    if (!first || !last) result.solarHealthUnavailable = 'no_history';
    else if (layout?.latitude == null || layout.longitude == null) result.solarHealthUnavailable = 'no_location';
    else if (!layout.manualLayout && !layout.result?.planes.length) result.solarHealthUnavailable = 'no_layout';
    else {
        const weatherStart = performance.now();
        const through = formatSiteDate(addDaysInSiteTimezone(now, -7, timeZone), timeZone);
        const archive = await refreshSolarAnalysisWeather(
            weatherLocation(layout.latitude, layout.longitude, timeZone),
            formatSiteDate(first.dayStart, timeZone), through, weather,
        );
        weatherMs = performance.now() - weatherStart;
        weather = archive.weather;
        weatherComplete = archive.complete;
        weatherRequests = archive.requests;
        result.weatherFrom = weather?.from ?? null;
        result.weatherThrough = weather?.through ?? null;
        result.weatherComplete = archive.complete;

        const healthStart = performance.now();
        const health = await evaluateSolarHealthIncremental({
            days, layout, timeZone, now, weather, existingCache: claim.health_years, started,
        });
        healthMs = performance.now() - healthStart;
        computedYears = health.computedYears;
        cachedYears = health.cachedYears;
        totalYears = health.totalYears;
        healthYears = health.healthYears;

        if (!health.complete) {
            const saved = await finishSolarAnalysis(claim, CHECKPOINT_RETRY_SECONDS, { weather, healthYears });
            logEvent('info', 'solar-analysis.checkpoint', {
                siteId, saved, durationMs: performance.now() - started, daysReadMs, ...readFields, weatherMs, healthMs,
                archiveDays: days.length, weatherRequests, computedYears, cachedYears, totalYears,
            });
            return;
        }
        result.solarHealth = health.solarHealth;
        result.solarHealthUnavailable = health.unavailable;
    }

    let savingsMs = 0;
    if (!first) result.savingsUnavailable = 'no_history';
    else if (timeline.reattribution && timeline.reattribution.status !== 'idle') result.savingsUnavailable = 'repricing';
    else if (!timeline.periods.length) result.savingsUnavailable = 'no_rate_plan';
    else if (!timeline.referencePeriods.length) result.savingsUnavailable = 'no_fixed_comparison_plan';
    else {
        const savingsStart = performance.now();
        const trend = result.solarHealth?.trend;
        result.savings = await evaluateSavingsWasm(makeSavingsWasmInput(
            days, timeline, history.billing_start_day || 1, now,
            trend?.agingConfidence ? trend.agingPercentPerYear : undefined,
        ));
        savingsMs = performance.now() - savingsStart;
    }

    // Compare the derived inputs again before publishing. The lease also prevents an expired worker
    // from replacing a snapshot after another worker has claimed the site.
    if ((await readInputs(siteId, now)).revision !== revision) {
        await finishSolarAnalysis(claim, 60);
        return;
    }
    const saved = await finishSolarAnalysis(claim, weatherComplete ? RECHECK_SECONDS : RETRY_SECONDS, {
        revision: weatherComplete ? revision : `weather-pending:${revision}`,
        result, weather, healthYears,
    });
    logEvent('info', 'solar-analysis.refresh', {
        siteId, saved, durationMs: performance.now() - started, daysReadMs, ...readFields, weatherMs, healthMs, savingsMs,
        archiveDays: days.length, weatherRequests, computedYears, cachedYears, totalYears,
        resultBytes: Buffer.byteLength(JSON.stringify(result)),
    });
}

export async function refreshNextSolarAnalysis(now = new Date()) {
    const claim = await claimSolarAnalysis();
    if (!claim) return false;
    try {
        await refresh(claim, now);
    } catch (error) {
        try {
            await withIoDeadline(3_000, () => finishSolarAnalysis(claim, RETRY_SECONDS), null);
        } catch (cleanupError) {
            logEvent('warn', 'solar-analysis.cleanup-failed', {
                siteId: claim.site_id,
                error: errorFields(cleanupError),
            });
        }
        logEvent('error', 'solar-analysis.refresh-failed', { siteId: claim.site_id, error: errorFields(error) });
        throw error;
    }
    return true;
}
