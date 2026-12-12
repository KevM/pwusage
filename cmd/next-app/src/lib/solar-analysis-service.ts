import { createHash } from 'node:crypto';
import { pool } from './db';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight, parseSiteLocalDateToMidnight } from './date-utils';
import { objectStoreFromEnv } from './history-archive/config';
import { checkIoDeadline, withIoDeadline } from './io-deadline';
import { errorFields, logEvent } from './observability';
import { HAS_SAMPLES_SQL } from './prototypes/compact-history-store';
import { PWUsageCoreWasmError } from './pwusage-core-wasm';
import type { SolarAnalysisSnapshot } from './solar-analysis-contract';
import { AnalysisYearLoader, readMonthDigests, yearLoadStatsFields } from './solar-analysis-history';
import {
    claimSolarAnalysis, finishSolarAnalysis, hasSolarHealthMonth, readSolarAnalysisSavingsCycles, recordSolarHealthMonths, type SolarAnalysisClaim,
} from './solar-analysis-repo';
import { evaluateSavingsIncremental, type SavingsCycleCache, type WorkBudget } from './solar-analysis-savings';
import { refreshSolarAnalysisWeather, weatherLocation } from './solar-analysis-weather';
import {
    finishSolarHealthWasm,
    evaluateSolarHealthYearWasm,
    makeSolarHealthFinishWasmInput,
    makeSolarHealthYearWasmInputFromFlows,
    type SolarHealthWeather,
    type SolarHealthYearCache,
    type SolarHealthYearCacheEntry,
    type SolarHealthYearOutput,
} from './solar-health-wasm';
import type { SiteSolarLayoutRow } from './solar-layout-repo';
import { SolarLayoutRepo } from './solar-layout-repo';
import { TariffTimelineRepo } from './tariff-timeline-repo';

const MODEL_VERSION = 2;
/** 2: keyed by the year's month digests instead of the read days. */
const HEALTH_YEAR_CACHE_VERSION = 2;
const RECHECK_SECONDS = 3600;
const RETRY_SECONDS = 900;
const CHECKPOINT_RETRY_SECONDS = 10;
/**
 * New work starts only if its estimate ends within this many ms of the invocation's start.
 * `SOLAR_ANALYSIS_WORK_BUDGET_MS` overrides it (tests force checkpoints with it).
 */
function workBudgetMs(): number {
    const value = Number(process.env.SOLAR_ANALYSIS_WORK_BUDGET_MS);
    return Number.isFinite(value) && value > 0 ? value : 25_000;
}
/** A phase that has done nothing yet may still price one Savings cycle until this long after the budget. */
const FORCED_PROGRESS_GRACE_MS = 7_000;
/** Estimate for a Solar Health year never computed before (Vercel: about 20 s for a full year). */
const DEFAULT_HEALTH_YEAR_MS = 15_000;

/** The invocation's work budget; each phase gets its own forced-progress allowance. */
class RefreshBudget {
    private worked = false;
    private readonly budgetMs = workBudgetMs();

    constructor(private readonly started: number) {}

    elapsed(): number {
        return performance.now() - this.started;
    }

    phase(): WorkBudget {
        let progressed = false;
        return {
            allows: (estimateMs: number) => {
                const ok = !this.worked || this.elapsed() + estimateMs <= this.budgetMs;
                if (ok) { this.worked = true; progressed = true; }
                return ok;
            },
            mustProgress: () => {
                if (progressed || this.elapsed() >= this.budgetMs + FORCED_PROGRESS_GRACE_MS) return false;
                this.worked = true;
                progressed = true;
                return true;
            },
        };
    }
}

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

function hashValue(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function computeYearCacheKey(
    year: number,
    digests: Map<string, string>,
    layout: SiteSolarLayoutRow,
    timeZone: string,
    weather: SolarHealthWeather | null,
): string {
    const prefix = `${year}-`;
    const snowDays = weather?.snowDays.filter(day => day.startsWith(prefix)).sort() ?? [];
    const monthDigests = [...digests.entries()].filter(([month]) => month.startsWith(prefix)).sort();
    return hashValue([
        HEALTH_YEAR_CACHE_VERSION,
        year,
        timeZone,
        layout.latitude,
        layout.longitude,
        layout.result,
        layout.manualLayout,
        snowDays,
        monthDigests,
    ]);
}

/**
 * Solar Health changes slowly and is watched over months, so it covers completed site-local months
 * only. The current month's digest changes with every new reading; leaving it out keeps each year's
 * cache key, and so its Solar Health result, unchanged until the month ends. Without this the
 * current year was recomputed (about 22 s) on every hourly refresh.
 */
function completedMonths(digests: Map<string, string>, monthStart: Date, timeZone: string): Map<string, string> {
    const current = formatSiteDate(monthStart, timeZone).slice(0, 7);
    return new Map([...digests].filter(([month]) => month < current));
}

/** Site-local years with at least one analysed day, oldest first. */
function analysedYears(digests: Map<string, string>): number[] {
    return [...new Set([...digests.keys()].map(month => Number(month.slice(0, 4))))].sort((a, b) => a - b);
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
        /** Time in `solar_health_finish`; absent when it did not run. */
        finishMs?: number;
        solarHealth: Awaited<ReturnType<typeof finishSolarHealthWasm>> | null;
        unavailable: 'no_layout' | 'no_history' | null;
        healthYears: SolarHealthYearCache;
        computedYears: number;
        cachedYears: number;
        totalYears: number;
    };

async function evaluateSolarHealthIncremental(params: {
    /** Completed months only (see `completedMonths`). */
    digests: Map<string, string>;
    loader: AnalysisYearLoader;
    layout: SiteSolarLayoutRow;
    timeZone: string;
    /** The current site-local month's start: days from here on are left out, and the finish runs as of it. */
    now: Date;
    weather: SolarHealthWeather | null;
    existingCache: SolarHealthYearCache | null;
    budget: WorkBudget;
}): Promise<IncrementalHealthResult> {
    const { digests, loader, layout, timeZone, now, weather, existingCache, budget } = params;
    const yearEntries = analysedYears(digests);
    const nextCache: Record<string, SolarHealthYearCacheEntry> = {};
    const outputs: SolarHealthYearOutput[] = [];
    let computedYears = 0;
    let cachedYears = 0;

    for (let index = 0; index < yearEntries.length; index++) {
        const year = yearEntries[index];
        const keyStr = String(year);
        const yearKey = computeYearCacheKey(year, digests, layout, timeZone, weather);
        const cached = existingCache?.years?.[keyStr];
        if (cached && cached.key === yearKey) {
            nextCache[keyStr] = cached;
            if (cached.output) outputs.push(cached.output);
            cachedYears++;
            continue;
        }
        if (!budget.allows(cached?.ms ?? DEFAULT_HEALTH_YEAR_MS)) {
            for (let rest = index; rest < yearEntries.length; rest++) {
                const restYear = yearEntries[rest];
                const restKeyStr = String(restYear);
                const restCached = existingCache?.years?.[restKeyStr];
                if (restCached && restCached.key === computeYearCacheKey(restYear, digests, layout, timeZone, weather)) {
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
        const yearStarted = performance.now();
        try {
            const output = await evaluateSolarHealthYearWasm(
                makeSolarHealthYearWasmInputFromFlows(
                    year, (await loader.year(year)).filter(day => day.dayStart < +now / 1000), layout, timeZone, weather ?? undefined,
                ),
            );
            nextCache[keyStr] = { key: yearKey, output, ms: performance.now() - yearStarted };
            outputs.push(output);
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
            if (error.code !== 'no_history') throw error;
            nextCache[keyStr] = { key: yearKey, output: null, ms: performance.now() - yearStarted };
        }
        computedYears++;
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
        const finishStarted = performance.now();
        const solarHealth = await finishSolarHealthWasm(
            makeSolarHealthFinishWasmInput(outputs, layout, timeZone, now, weather ?? undefined),
        );
        return {
            complete: true,
            finishMs: performance.now() - finishStarted,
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
        pool.query<{ billing_start_day: number | null; first: Date | null; last: Date | null; revision: string; days: number; backfill_outcome: string | null }>(`
            SELECT s.billing_start_day, b.last_outcome AS backfill_outcome, min(a.day_start) FILTER (WHERE ${HAS_SAMPLES_SQL('a.')}) AS first,
                max(a.day_start) FILTER (WHERE ${HAS_SAMPLES_SQL('a.')}) AS last,
                count(a.day_start)::int AS days,
                md5(coalesce(string_agg(a.day_start::text || ':' || a.revision || ':' || a.status,
                    ',' ORDER BY a.day_start), '')) AS revision
            FROM "Site" s LEFT JOIN "EnergyDayArchive" a ON a.site_id = s.id AND a.status IS NOT NULL
            LEFT JOIN "SiteHistoryBackfill" b ON b.site_id = s.id
            WHERE s.id = $1 GROUP BY s.id, b.last_outcome
        `, [siteId]),
        new SolarLayoutRepo().getBySiteId(siteId),
        new TariffTimelineRepo().getTimeline(siteId, null),
    ]);
    const history = rows[0];
    if (!history) throw new Error('Missing solar analysis site');
    const day = formatSiteDate(now, timeline.timezone);
    const revision = hashValue([
        MODEL_VERSION, day, history.revision, history.backfill_outcome, history.billing_start_day, timeline.timezone, timeline.currency,
        timeline.periods, timeline.referencePeriods, timeline.battery, timeline.systemCosts, timeline.holidayDates,
        timeline.reattribution?.status, layout?.latitude, layout?.longitude, layout?.result, layout?.manualLayout,
    ]);
    return { history, layout, timeline, revision };
}

function analysisHistoryCoverage(outcome: string | null): SolarAnalysisSnapshot['historyCoverage'] {
    switch (outcome) {
        case 'finished': return 'complete';
        case 'finished-unverified': return 'partial';
        case 'no-tokens': return 'reconnect';
        case null: return 'partial';
        default: return 'loading';
    }
}

async function refresh(claim: SolarAnalysisClaim, now: Date) {
    const siteId = claim.site_id;
    const started = performance.now();
    const budget = new RefreshBudget(started);
    const { history, layout, timeline, revision } = await readInputs(siteId, now);
    if (claim.revision === revision) {
        await finishSolarAnalysis(claim, RECHECK_SECONDS);
        return;
    }

    const timeZone = timeline.timezone;
    const end = addDaysInSiteTimezone(getSiteMidnight(now, timeZone), 1, timeZone);
    // Keys come from row metadata read before any day, so a day changing mid-run can only make a key
    // stale (priced again later), never attach older numbers to a newer key.
    const digestStart = performance.now();
    const digests = history.first ? await readMonthDigests(pool, siteId, timeZone, history.first, end) : new Map<string, string>();
    const digestMs = performance.now() - digestStart;
    const loader = new AnalysisYearLoader({
        pool, siteId, timeZone, from: history.first ?? end, end, now, objects: history.first ? objectStoreFromEnv() : null,
    });
    const first = history.first;
    const last = history.last;
    const result: SolarAnalysisSnapshot = {
        computedAt: now.toISOString(),
        historyFrom: first ? formatSiteDate(first, timeZone) : null,
        historyThrough: last ? formatSiteDate(last, timeZone) : null,
        historyCoverage: analysisHistoryCoverage(history.backfill_outcome),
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
    let healthFinishMs = 0;
    let computedYears = 0;
    let cachedYears = 0;
    let totalYears = 0;
    let healthYears = claim.health_years;
    let healthComplete = true;

    if (!first || !last) result.solarHealthUnavailable = 'no_history';
    else if (layout?.latitude == null || layout.longitude == null) result.solarHealthUnavailable = 'no_location';
    else if (!layout.manualLayout && !layout.result?.planes.length) result.solarHealthUnavailable = 'no_layout';
    else {
        const weatherStart = performance.now();
        const through = formatSiteDate(addDaysInSiteTimezone(now, -7, timeZone), timeZone);
        const archive = await refreshSolarAnalysisWeather(
            weatherLocation(layout.latitude, layout.longitude, timeZone),
            formatSiteDate(first, timeZone), through, weather,
        );
        weatherMs = performance.now() - weatherStart;
        weather = archive.weather;
        weatherComplete = archive.complete;
        weatherRequests = archive.requests;
        result.weatherFrom = weather?.from ?? null;
        result.weatherThrough = weather?.through ?? null;
        result.weatherComplete = archive.complete;

        const healthStart = performance.now();
        const monthStart = parseSiteLocalDateToMidnight(`${formatSiteDate(now, timeZone).slice(0, 7)}-01`, timeZone);
        const health = await evaluateSolarHealthIncremental({
            digests: completedMonths(digests, monthStart, timeZone), loader, layout, timeZone, now: monthStart, weather,
            existingCache: claim.health_years, budget: budget.phase(),
        });
        healthMs = performance.now() - healthStart;
        computedYears = health.computedYears;
        cachedYears = health.cachedYears;
        totalYears = health.totalYears;
        healthYears = health.healthYears;
        healthComplete = health.complete;
        if (health.complete) {
            healthFinishMs = health.finishMs ?? 0;
            result.solarHealth = health.solarHealth;
            result.solarHealthUnavailable = health.unavailable;
        }
    }

    let savingsMs = 0;
    let savingsFinishMs = 0;
    let savingsComplete = true;
    let savingsCycles: SavingsCycleCache | null | undefined;
    let savingsCyclesComputed = 0;
    let savingsCyclesCached = 0;
    let savingsCyclesTotal = 0;
    if (!first) result.savingsUnavailable = 'no_history';
    else if (timeline.reattribution && timeline.reattribution.status !== 'idle') result.savingsUnavailable = 'repricing';
    else if (!timeline.periods.length) result.savingsUnavailable = 'no_rate_plan';
    else if (!timeline.referencePeriods.length) result.savingsUnavailable = 'no_fixed_comparison_plan';
    else if (!healthComplete) savingsComplete = false;
    else {
        const savingsStart = performance.now();
        const trend = result.solarHealth?.trend;
        const savings = await evaluateSavingsIncremental({
            timeline, billingDay: history.billing_start_day || 1, now, first, digests,
            loadDays: (from, to) => loader.days(from, to),
            cache: await readSolarAnalysisSavingsCycles(siteId), budget: budget.phase(),
            measuredAgingPercentPerYear: trend?.agingConfidence ? trend.agingPercentPerYear : undefined,
        });
        savingsMs = performance.now() - savingsStart;
        savingsCycles = savings.cache;
        savingsCyclesComputed = savings.computed;
        savingsCyclesCached = savings.cached;
        savingsCyclesTotal = savings.total;
        savingsComplete = savings.complete;
        if (savings.complete) {
            savingsFinishMs = savings.finishMs;
            result.savings = savings.savings;
        }
    }

    const fields = () => ({
        siteId, durationMs: performance.now() - started, digestMs, ...yearLoadStatsFields(loader.stats),
        weatherMs, healthMs, healthFinishMs, savingsMs, savingsFinishMs, archiveDays: history.days, weatherRequests,
        computedYears, cachedYears, totalYears, savingsCyclesComputed, savingsCyclesCached, savingsCyclesTotal,
    });
    if (!healthComplete || !savingsComplete) {
        // Never publish part of a refresh: keep the work done so far and resume shortly.
        const saved = await finishSolarAnalysis(claim, CHECKPOINT_RETRY_SECONDS, { weather, healthYears, savingsCycles });
        logEvent('info', 'solar-analysis.checkpoint', { ...fields(), saved });
        return;
    }

    // Compare the derived inputs again before publishing. The lease also prevents an expired worker
    // from replacing a snapshot after another worker has claimed the site. The caches are still kept:
    // their keys describe the rows that were read.
    if ((await readInputs(siteId, now)).revision !== revision) {
        await finishSolarAnalysis(claim, 60, { weather, healthYears, savingsCycles });
        return;
    }
    const saved = await finishSolarAnalysis(claim, weatherComplete ? RECHECK_SECONDS : RETRY_SECONDS, {
        revision: weatherComplete ? revision : `weather-pending:${revision}`,
        result, weather, healthYears, savingsCycles,
    });
    logEvent('info', 'solar-analysis.refresh', {
        ...fields(), saved, resultBytes: Buffer.byteLength(JSON.stringify(result)),
    });
    if (saved && result.solarHealth) await recordHealthMonths(siteId, result.solarHealth, computedYears > 0);
}

/**
 * Record the published months. A computed year means a month completed or the inputs changed. The year
 * may also have been computed by an earlier refresh that checkpointed, so a latest month with no row yet
 * is recorded too.
 */
async function recordHealthMonths(
    siteId: string, solarHealth: NonNullable<SolarAnalysisSnapshot['solarHealth']>, computedYear: boolean,
): Promise<void> {
    const months = solarHealth.trend.months;
    const latest = months.reduce<(typeof months)[number] | null>(
        (last, m) => (!last || m.year * 12 + m.month > last.year * 12 + last.month ? m : last), null);
    if (!latest) return;
    try {
        if (!computedYear && await hasSolarHealthMonth(siteId, latest.year, latest.month)) return;
        await recordSolarHealthMonths(siteId, months, {
            year: latest.year, month: latest.month,
            scoreVsNew: solarHealth.score?.scoreVsNew ?? null,
            agingPercentPerYear: solarHealth.trend.agingPercentPerYear ?? null,
        });
    } catch (error) {
        // The snapshot is already published; the next publish writes the months again.
        logEvent('warn', 'solar-analysis.months-failed', { siteId, error: errorFields(error) });
    }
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
