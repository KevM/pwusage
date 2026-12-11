import type { SiteWithTariffs } from './db-types';
import { readCurrentBilling } from './current-billing-service';
import { loadHouseholdPatternForSite, toPlanningContextDTO } from './household-pattern-service';
import { SiteRepo } from './site-repo';
import { SmartShiftJobsRepo } from './smart-shift-jobs-repo';
import { pickSmartShiftJob } from './smart-shift-job-pick';
import type { SiteLoadProfile } from './smart-shift-jobs';
import {
    evaluateSmartShiftWasm,
    type SmartShiftEvaluationDTO,
    type SmartShiftLoadTimingDTO,
    type SmartShiftUnavailableReason,
} from './smart-shift-wasm';
import { getSolarForecastForSite, MAXIMUM_USABLE_AGE_MS, OPEN_METEO_ATTRIBUTION } from './solar-forecast-service';

export interface SmartShiftViewModel {
    state: 'ready' | 'no-jobs' | 'unavailable';
    site: {
        id: string;
        name: string;
        timezone: string;
    };
    currencyCode: string;
    nowSec: number;
    billingCycleEndSec: number;
    balanceSourceTimeSec: number | null;
    minorUnit: number;
    jobs: SiteLoadProfile[];
    selectedJobId: string | null;
    timing: SmartShiftLoadTimingDTO | null;
    evaluations: SmartShiftEvaluationDTO[];
    unavailableReason: SmartShiftUnavailableReason | null;
    usesSolar: boolean;
    solarAttribution: { label: string; url: string } | null;
    forecastStatus: 'ready' | 'none' | 'unusable';
    forecastFetchedAtSec: number | null;
    energyDataThrough: string | null;
    calculatedAt: string;
}

export interface EvaluateSmartShiftOptions {
    now?: Date;
    refreshStale?: boolean;
    scheduleBackground?: (fn: () => Promise<void>) => void;
    /** This browser's remembered job (from its cookie); the shared isSelected column is not consulted. */
    jobPick?: string | null;
    /**
     * A bill read the caller already started (any load-timing horizon of at least the 7-day
     * default). Smart Shift only searches to midnight tomorrow and projects to the cycle end, so a
     * longer horizon does not change its result. `refreshStale` is ignored when this is given.
     */
    billing?: ReturnType<typeof readCurrentBilling>;
    site?: Pick<SiteWithTariffs, 'id' | 'name' | 'timezone' | 'tariffs'>;
    deps?: {
        siteRepo?: Pick<SiteRepo, 'getSite'>;
        jobsRepo?: Pick<SmartShiftJobsRepo, 'listOrSeed'>;
        readBilling?: typeof readCurrentBilling;
        loadPattern?: typeof loadHouseholdPatternForSite;
        getForecast?: typeof getSolarForecastForSite;
        evaluateWasm?: typeof evaluateSmartShiftWasm;
    };
}

export async function evaluateSmartShiftForSite(
    siteId: string,
    options: EvaluateSmartShiftOptions = {},
): Promise<SmartShiftViewModel | null> {
    const now = options.now ?? new Date();
    const siteRepo = options.deps?.siteRepo ?? new SiteRepo();
    const jobsRepo = options.deps?.jobsRepo ?? new SmartShiftJobsRepo();
    const readBilling = options.deps?.readBilling ?? readCurrentBilling;
    const loadPattern = options.deps?.loadPattern ?? loadHouseholdPatternForSite;
    const getForecast = options.deps?.getForecast ?? getSolarForecastForSite;
    const evaluateWasm = options.deps?.evaluateWasm ?? evaluateSmartShiftWasm;

    const site = options.site ?? (await siteRepo.getSite(siteId));
    if (!site) return null;

    const [billingResult, patternEntry, forecastResult, jobs] = await Promise.all([
        options.billing ?? readBilling(siteId, {
            includeOutlook: false,
            includeLoadTimingTimeline: true,
            refreshStale: options.refreshStale,
        }),
        loadPattern({ id: site.id, timezone: site.timezone }, now),
        getForecast(
            { id: site.id, timezone: site.timezone },
            {
                now,
                allowBlockingRefresh: false,
                scheduleBackground: options.scheduleBackground,
            },
        ),
        jobsRepo.listOrSeed(siteId),
    ]);

    if (billingResult.status !== 'current') {
        return null;
    }

    const { summary } = billingResult;
    const currencyCode = summary.currentBill.currency || 'USD';
    const rawNowSec = Math.floor(now.getTime() / 1000);
    const billingCycleEndSec = Math.floor(Date.parse(summary.currentBill.cycleEnd) / 1000);
    const balanceSourceTimeSec = summary.sources.energyDataThrough
        ? Math.floor(Date.parse(summary.sources.energyDataThrough) / 1000)
        : null;
    const nowSec =
        balanceSourceTimeSec !== null && Number.isFinite(balanceSourceTimeSec)
            ? Math.max(rawNowSec, balanceSourceTimeSec)
            : rawNowSec;

    const selectedJobId = pickSmartShiftJob(jobs, options.jobPick);

    if (jobs.length === 0) {
        return {
            state: 'no-jobs',
            site: { id: site.id, name: site.name, timezone: site.timezone },
            currencyCode,
            nowSec,
            billingCycleEndSec,
            balanceSourceTimeSec,
            minorUnit: 0.01,
            jobs: [],
            selectedJobId: null,
            timing: null,
            evaluations: [],
            unavailableReason: null,
            usesSolar: false,
            solarAttribution: null,
            forecastStatus: forecastResult.status === 'ready' ? 'ready' : 'none',
            forecastFetchedAtSec: forecastResult.status === 'ready' ? forecastResult.fetchedAtSec : null,
            energyDataThrough: summary.sources.energyDataThrough,
            calculatedAt: summary.sources.calculatedAt,
        };
    }

    const rawLoadTiming = summary.loadTiming;

    if (!rawLoadTiming) {
        const hasTariffs = Array.isArray(site.tariffs) && site.tariffs.length > 0;
        const unavailableReason: SmartShiftUnavailableReason =
            summary.currentBill.status === 'incomplete-attribution' && hasTariffs
                ? 'incompleteBalance'
                : 'missingTariff';

        return {
            state: 'unavailable',
            site: { id: site.id, name: site.name, timezone: site.timezone },
            currencyCode,
            nowSec,
            billingCycleEndSec,
            balanceSourceTimeSec,
            minorUnit: 0.01,
            jobs,
            selectedJobId,
            timing: null,
            evaluations: [],
            unavailableReason,
            usesSolar: false,
            solarAttribution: null,
            forecastStatus: forecastResult.status === 'ready' ? 'ready' : 'none',
            forecastFetchedAtSec: forecastResult.status === 'ready' ? forecastResult.fetchedAtSec : null,
            energyDataThrough: summary.sources.energyDataThrough,
            calculatedAt: summary.sources.calculatedAt,
        };
    }

    const timing: SmartShiftLoadTimingDTO = {
        hasTariff: rawLoadTiming.hasTariff,
        hasCycleData: rawLoadTiming.hasCycleData,
        activeIsCheapest: rawLoadTiming.activeIsCheapest,
        periods: rawLoadTiming.periods,
        pricingPeriods: rawLoadTiming.pricingPeriods,
        tariffTimeline: (rawLoadTiming.tariffTimeline ?? []).map(segment => ({
            start: Math.floor(Date.parse(segment.start) / 1000),
            end: Math.floor(Date.parse(segment.end) / 1000),
            periodKey: segment.periodKey,
            tariffName: segment.tariffName,
            name: segment.name,
            buyRate: segment.buyRate,
            sellRate: segment.sellRate,
        })),
        nextCheaper: rawLoadTiming.nextCheaper ?? null,
        nextCheaperPhrase: rawLoadTiming.nextCheaperPhrase ?? null,
        nextStartPhraseByKey: rawLoadTiming.nextStartPhraseByKey ?? {},
    };

    const computedAtSec = Math.floor(Date.parse(patternEntry.computedAt) / 1000);
    const contextDto = toPlanningContextDTO(patternEntry.pattern, site.timezone, computedAtSec);

    const forecastAgeMs =
        forecastResult.status === 'ready' ? now.getTime() - forecastResult.fetchedAtSec * 1000 : Infinity;
    const forecastAvailable =
        forecastResult.status === 'ready' && forecastAgeMs >= 0 && forecastAgeMs <= MAXIMUM_USABLE_AGE_MS;

    const wasmOutput = await evaluateWasm({
        nowSec,
        timing,
        forecastAvailable,
        intervals: forecastAvailable ? forecastResult.intervals : null,
        context: contextDto,
        balanceSourceTimeSec,
        billingCycleEndSec,
        currencyCode,
        timeZone: site.timezone,
        profiles: jobs.map(job => ({
            id: job.id,
            name: job.name,
            kind: job.kind,
            energyKwh: job.energyKwh,
            durationHours: job.durationHours,
            carSettings: job.carSettings ?? null,
            size: job.size ?? null,
            actionVerb: job.actionVerb ?? null,
            symbol: job.symbol ?? null,
        })),
    });

    const selectedEval =
        wasmOutput.evaluations.find(e => e.profileId === selectedJobId) ?? wasmOutput.evaluations[0] ?? null;
    const usesSolar = selectedEval?.projection === 'forecast';
    const forecastStatus: 'ready' | 'none' | 'unusable' =
        forecastAvailable && usesSolar
            ? 'ready'
            : forecastResult.status === 'ready' || selectedEval?.forecastUnavailableReason
              ? 'unusable'
              : 'none';

    return {
        state: 'ready',
        site: { id: site.id, name: site.name, timezone: site.timezone },
        currencyCode,
        nowSec,
        billingCycleEndSec,
        balanceSourceTimeSec,
        minorUnit: wasmOutput.minorUnit,
        jobs,
        selectedJobId,
        timing,
        evaluations: wasmOutput.evaluations,
        unavailableReason: null,
        usesSolar,
        solarAttribution: usesSolar ? OPEN_METEO_ATTRIBUTION : null,
        forecastStatus,
        forecastFetchedAtSec: forecastResult.status === 'ready' ? forecastResult.fetchedAtSec : null,
        energyDataThrough: summary.sources.energyDataThrough,
        calculatedAt: summary.sources.calculatedAt,
    };
}
