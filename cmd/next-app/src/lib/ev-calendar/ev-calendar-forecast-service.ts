import { Temporal } from '@js-temporal/polyfill';
import { readCurrentBilling } from '../current-billing-service';
import { createEnergyRepo } from '../energy-repo-factory';
import { loadHouseholdPatternForSite, toPlanningContextDTO } from '../household-pattern-service';
import { SiteRepo } from '../site-repo';
import { resolveCarDrivingSettings, type SiteLoadProfile } from '../smart-shift-jobs';
import { SmartShiftJobsRepo } from '../smart-shift-jobs-repo';
import type { SmartShiftLoadTimingDTO } from '../smart-shift-wasm';
import { getSolarForecastForSite, MAXIMUM_USABLE_AGE_MS } from '../solar-forecast-service';
import { planVehicleCharges, type VehicleChargePlanDTO } from './charge-planner';
import { syncSiteCalendars, type CalendarSyncDeps } from './calendar-sync-service';
import { EvCalendarRepo, type CalendarSubscription, type TripForecast } from './ev-calendar-repo';
import { detectCompletedEvCharge, type DetectedEvChargePrompt } from './ev-charge-detection';
import { resolveVehicleCurrentSoc, VehicleSocRepo, type VehicleCurrentSoc } from './vehicle-soc-repo';

const SYNC_COOLDOWN_MS = 5 * 60 * 1000;
const DETECT_LOOKBACK_MS = 48 * 60 * 60 * 1000;

export interface EvCalendarBillSummaryDTO {
    hasPlannedCharges: boolean;
    totalPlannedWallKwh: number;
    totalEstimatedCost: number;
    totalExportCushionKwh: number;
    totalGridKwh: number;
    currencyCode: string;
}

export interface EvCalendarForecastDTO {
    siteId: string;
    timeZone: string;
    currencyCode: string;
    hasCalendars: boolean;
    subscriptions: CalendarSubscription[];
    lastSyncedAt: string | null;
    syncStatus: string | null;
    detectedCharge: DetectedEvChargePrompt | null;
    vehicles: VehicleChargePlanDTO[];
    billSummary: EvCalendarBillSummaryDTO;
    generatedAt: string;
}

/**
 * The bill read the forecast needs. Its load-timing timeline runs 11 days ahead so charges can be
 * planned past the 7-day default. A caller that also renders Smart Shift can start this read once
 * and pass it to both (`billing` here and in `evaluateSmartShiftForSite`).
 */
export const EV_FORECAST_BILLING_OPTIONS = {
    includeOutlook: false,
    includeLoadTimingTimeline: true,
    loadTimingHorizonDays: 11,
    refreshStale: false,
} as const;

export interface EvCalendarForecastOptions {
    now?: Date;
    syncIfStale?: boolean;
    forceSync?: boolean;
    scheduleBackground?: (fn: () => Promise<void>) => void;
    /** A read the caller already started with `EV_FORECAST_BILLING_OPTIONS`; skips this function's own read. */
    billing?: ReturnType<typeof readCurrentBilling>;
    deps?: {
        siteRepo?: Pick<SiteRepo, 'getSite'>;
        jobsRepo?: Pick<SmartShiftJobsRepo, 'listOrSeed'>;
        calendarRepo?: Pick<EvCalendarRepo, 'listSubscriptions' | 'listTripForecasts'>
            & Partial<Pick<EvCalendarRepo, 'pruneFinishedTrips'>>;
        socRepo?: Pick<VehicleSocRepo, 'latestBySite' | 'getDismissedChargeEndedAt'>
            & Partial<Pick<VehicleSocRepo, 'latestConfirmedAnchorsBySite'>>;
        syncCalendars?: (siteId: string, deps?: CalendarSyncDeps, options?: { force?: boolean }) => Promise<unknown>;
        readBilling?: typeof readCurrentBilling;
        loadPattern?: typeof loadHouseholdPatternForSite;
        getForecast?: typeof getSolarForecastForSite;
        readRecentEnergy?: (siteId: string, timeZone: string, from: Date, to: Date) => Promise<Array<{ timestamp: Date | string; load_power: number }>>;
    };
}

const roundOne = (n: number) => Math.round(n * 10) / 10;
const roundTwo = (n: number) => Math.round(n * 100) / 100;

function shouldSyncSubscriptions(subscriptions: readonly CalendarSubscription[], now: Date, timeZone: string): boolean {
    if (subscriptions.length === 0) return false;
    const today = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timeZone).toPlainDate();
    return subscriptions.some(sub => {
        if (!sub.lastParsedAt || !sub.lastFetchedAt) return true;
        const parsedDay = Temporal.Instant.from(sub.lastParsedAt).toZonedDateTimeISO(timeZone).toPlainDate();
        if (!parsedDay.equals(today)) return true;
        const fetchedMs = Date.parse(sub.lastFetchedAt);
        return !Number.isFinite(fetchedMs) || now.getTime() - fetchedMs >= SYNC_COOLDOWN_MS;
    });
}

function summarizeBillImpact(vehicles: readonly VehicleChargePlanDTO[], currencyCode: string): EvCalendarBillSummaryDTO {
    let totalPlannedWallKwh = 0;
    let totalEstimatedCost = 0;
    let totalExportCushionKwh = 0;
    let totalGridKwh = 0;
    let hasPlannedCharges = false;

    for (const vehicle of vehicles) {
        for (const charge of [vehicle.charge1, vehicle.charge2]) {
            if (!charge) continue;
            hasPlannedCharges = true;
            totalPlannedWallKwh += charge.wallKwh;
            totalEstimatedCost += charge.estimatedCost;
            totalExportCushionKwh += charge.exportCushionKwh;
            totalGridKwh += charge.gridKwh;
        }
    }

    return {
        hasPlannedCharges,
        totalPlannedWallKwh: roundOne(totalPlannedWallKwh),
        totalEstimatedCost: roundTwo(totalEstimatedCost),
        totalExportCushionKwh: roundOne(totalExportCushionKwh),
        totalGridKwh: roundOne(totalGridKwh),
        currencyCode,
    };
}

/**
 * Builds the headless-safe Next-2-Charges forecast for a site (no per-trip distances,
 * addresses, or coordinates). Optionally syncs stale calendars on demand first.
 */
export async function getEvCalendarForecastForSite(
    siteId: string,
    options: EvCalendarForecastOptions = {},
): Promise<EvCalendarForecastDTO | null> {
    const now = options.now ?? new Date();
    const siteRepo = options.deps?.siteRepo ?? new SiteRepo();
    const jobsRepo = options.deps?.jobsRepo ?? new SmartShiftJobsRepo();
    const calendarRepo = options.deps?.calendarRepo ?? new EvCalendarRepo();
    const socRepo = options.deps?.socRepo ?? new VehicleSocRepo();
    const syncFn = options.deps?.syncCalendars ?? ((id, deps, opts) => syncSiteCalendars(id, deps, opts));
    const readBilling = options.deps?.readBilling ?? readCurrentBilling;
    const loadPattern = options.deps?.loadPattern ?? loadHouseholdPatternForSite;
    const getForecast = options.deps?.getForecast ?? getSolarForecastForSite;
    const readRecentEnergy = options.deps?.readRecentEnergy
        ?? ((id, tz, from, to) => createEnergyRepo(tz).getRawEnergyData(id, from, to));

    const site = await siteRepo.getSite(siteId);
    if (!site) return null;

    let subscriptions = await calendarRepo.listSubscriptions(siteId);
    const jobs = await jobsRepo.listOrSeed(siteId);
    if (options.forceSync || (options.syncIfStale !== false && shouldSyncSubscriptions(subscriptions, now, site.timezone))) {
        try {
            await syncFn(siteId, undefined, options.forceSync ? { force: true } : undefined);
            subscriptions = await calendarRepo.listSubscriptions(siteId);
        } catch {
            // Transient sync failures still serve the latest cached forecast.
        }
    } else if (subscriptions.length > 0 && typeof calendarRepo.pruneFinishedTrips === 'function') {
        // Reconcile any completed cached trips into VehicleSocSnapshot even on cached-only reads
        // (e.g. Bill Outlook with `syncIfStale: false`) so finished driving is never dropped silently.
        const pruneCars = jobs
            .filter(j => j.kind === 'car' && j.carSettings)
            .map(j => ({
                jobId: j.id,
                capacityKwh: j.carSettings!.capacityKwh,
                initialStateOfCharge: j.carSettings!.initialStateOfCharge,
                driving: resolveCarDrivingSettings(j.carSettings!),
                createdAt: j.createdAt ?? null,
            }));
        if (pruneCars.length > 0) {
            await calendarRepo.pruneFinishedTrips(siteId, now, pruneCars);
        }
    }

    const [
        snapshotsByJob,
        confirmedAnchorsByJob,
        trips,
        dismissedEndedAt,
        billingResult,
        patternEntry,
        forecastResult,
        recentRows,
    ] =
        await Promise.all([
            socRepo.latestBySite(siteId),
            socRepo.latestConfirmedAnchorsBySite
                ? socRepo.latestConfirmedAnchorsBySite(siteId)
                : Promise.resolve(new Map()),
            subscriptions.length > 0 ? calendarRepo.listTripForecasts(siteId) : Promise.resolve<TripForecast[]>([]),
            socRepo.getDismissedChargeEndedAt(siteId),
            options.billing ?? readBilling(siteId, EV_FORECAST_BILLING_OPTIONS),
            loadPattern({ id: site.id, timezone: site.timezone }, now),
            getForecast(
                { id: site.id, timezone: site.timezone },
                { now, allowBlockingRefresh: false, scheduleBackground: options.scheduleBackground },
            ),
            readRecentEnergy(siteId, site.timezone, new Date(now.getTime() - DETECT_LOOKBACK_MS), now).catch(() => []),
        ]);

    const carJobs: SiteLoadProfile[] = jobs.filter(j => j.kind === 'car' && j.carSettings);
    const socByJob = new Map<string, VehicleCurrentSoc>();
    for (const car of carJobs) {
        socByJob.set(car.id, resolveVehicleCurrentSoc(car, snapshotsByJob.get(car.id) ?? null, now));
    }

    const detectedCharge = detectCompletedEvCharge({
        rows: recentRows,
        cars: carJobs,
        socByJob,
        confirmedAnchorByJob: confirmedAnchorsByJob,
        rawSnapshotsByJob: snapshotsByJob,
        dismissedEndedAt,
        now,
    });

    const summary = billingResult.status === 'current' ? billingResult.summary : null;
    const currencyCode = summary?.currentBill.currency || 'USD';
    const billingCycleEndSec = summary
        ? Math.floor(Date.parse(summary.currentBill.cycleEnd) / 1000)
        : Math.floor(now.getTime() / 1000) + 14 * 86_400;

    let timing: SmartShiftLoadTimingDTO | null = null;
    if (summary?.loadTiming) {
        timing = {
            hasTariff: summary.loadTiming.hasTariff,
            hasCycleData: summary.loadTiming.hasCycleData,
            activeIsCheapest: summary.loadTiming.activeIsCheapest,
            periods: summary.loadTiming.periods,
            pricingPeriods: summary.loadTiming.pricingPeriods,
            tariffTimeline: (summary.loadTiming.tariffTimeline ?? []).map(segment => ({
                start: Math.floor(Date.parse(segment.start) / 1000),
                end: Math.floor(Date.parse(segment.end) / 1000),
                periodKey: segment.periodKey,
                tariffName: segment.tariffName,
                name: segment.name,
                buyRate: segment.buyRate,
                sellRate: segment.sellRate,
            })),
            nextCheaper: summary.loadTiming.nextCheaper ?? null,
            nextCheaperPhrase: summary.loadTiming.nextCheaperPhrase ?? null,
            nextStartPhraseByKey: summary.loadTiming.nextStartPhraseByKey ?? {},
        };
    }

    const computedAtSec = Math.floor(Date.parse(patternEntry.computedAt) / 1000);
    const planningContext = toPlanningContextDTO(patternEntry.pattern, site.timezone, computedAtSec);
    const forecastAgeMs = forecastResult.status === 'ready' ? now.getTime() - forecastResult.fetchedAtSec * 1000 : Infinity;
    const intervals = forecastResult.status === 'ready' && forecastAgeMs >= 0 && forecastAgeMs <= MAXIMUM_USABLE_AGE_MS
        ? forecastResult.intervals
        : null;

    // Share the site's projected export-cushion banks across vehicles so two cars never double-spend
    // the same bank in the Bill Outlook summary.
    const sharedBanksRef: { current: Map<string, number> | null } = { current: null };
    const vehicles: VehicleChargePlanDTO[] = subscriptions.length > 0
        ? carJobs.map(car => planVehicleCharges({
            car,
            estimatedSoc: socByJob.get(car.id)!,
            trips,
            timing,
            context: planningContext,
            intervals,
            now,
            billingCycleEndSec,
            timeZone: site.timezone,
            sharedBanksRef,
            confirmedAnchor: confirmedAnchorsByJob.get(car.id) ?? null,
        }))
        : [];

    const latestFetched = subscriptions
        .map(s => s.lastFetchedAt)
        .filter((v): v is string => Boolean(v))
        .sort()
        .pop() ?? null;
    const syncStatus = subscriptions.find(s => s.lastStatus && s.lastStatus !== 'ok' && s.lastStatus !== 'not_modified')?.lastStatus
        ?? subscriptions[0]?.lastStatus
        ?? null;

    return {
        siteId,
        timeZone: site.timezone,
        currencyCode,
        hasCalendars: subscriptions.length > 0,
        subscriptions,
        lastSyncedAt: latestFetched,
        syncStatus,
        detectedCharge,
        vehicles,
        billSummary: summarizeBillImpact(vehicles, currencyCode),
        generatedAt: now.toISOString(),
    };
}
