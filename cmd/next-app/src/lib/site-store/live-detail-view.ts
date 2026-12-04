import { addDaysInSiteTimezone, formatSiteDate, parseSiteLocalDateToMidnight } from '../date-utils';
import type { DayRecordJson } from '../day-records';
import type { EnergyData, Tariff } from '../db-types';
import { STORED_LIVE_MAX_AGE_MS } from '../live-page-data';
import type { LoadTimingView } from '../load-timing';
import type { MobileBillSummary, MobileLivePowerContract } from '../mobile-dashboard-contract';
import { buildCumulativeModel, buildSnapshotModel } from '../sankey/build-flow-model';
import { getRenderer } from '../sankey/renderers/registry';
import { Schedule } from '../schedule';
import { sumTodayRows, type TodayTotals } from '../today-totals';
import { dayToEnergyRows, latestSlotPower, todayPeriodsFromDay, type LatestSlotPower, type TodayPeriodUsage } from './derive';
import type { SiteStoreInitialData, SiteStoreSite, SiteStoreState } from './site-store';

export interface LatestStoredReadingSeed {
    timestamp: string;
    solarPower: number;
    loadPower: number;
    gridPower: number;
    batteryPower: number;
    batterySoc: number | null;
}

export interface LiveDetailViewModel {
    siteId: string;
    siteName: string;
    siteTimezone: string;
    batterySoC: number | null;
    batteryPower: number;
    solarPower: number;
    gridPower: number;
    loadPower: number;
    asOf: Date | null;
    checking: boolean;
    connectionRequired: boolean;
    unauthorized: boolean;
    waitingForTodayReading: boolean;
    today: TodayPeriodUsage[];
    todayPricingUnavailable: boolean;
    cyclePricingUnavailable: boolean;
    todayTotals: TodayTotals;
    todayChartRows: EnergyData[];
    todayStart: Date;
    todayEnd: Date;
    now: Date;
    hasTariff: boolean;
    loadTiming: LoadTimingView | null;
    sankeySnapshotSvg: string | null;
    sankeyCumulativeSvg: string | null;
}

export interface LiveDetailSeed {
    store: SiteStoreInitialData;
    billSummary: MobileBillSummary | null;
    now: Date;
    /** Fallback reading from before yesterday, for sites disconnected >2 days. */
    latestStoredReading?: LatestStoredReadingSeed | null;
}

interface BuildInputs {
    site: SiteStoreSite;
    tariffs: readonly Tariff[];
    today: DayRecordJson | null;
    yesterday: DayRecordJson | null;
    power: MobileLivePowerContract | null;
    billSummary: MobileBillSummary | null;
    latestStoredReading: LatestStoredReadingSeed | null;
    now: Date;
    checking: boolean;
    connectionRequired: boolean;
    unauthorized: boolean;
}

function parseLatestStoredReading(seed: LatestStoredReadingSeed | null): LatestSlotPower | null {
    if (!seed) return null;
    const ms = Date.parse(seed.timestamp);
    if (!Number.isFinite(ms)) return null;
    return {
        timestamp: new Date(ms),
        solarPower: seed.solarPower,
        loadPower: seed.loadPower,
        gridPower: seed.gridPower,
        batteryPower: seed.batteryPower,
        batterySoc: seed.batterySoc,
    };
}

function buildLiveDetailView({
    site,
    tariffs,
    today,
    yesterday,
    power,
    billSummary,
    latestStoredReading,
    now,
    checking,
    connectionRequired,
    unauthorized,
}: BuildInputs): LiveDetailViewModel {
    const timeZone = site.timezone || 'UTC';
    const siteLocalDay = formatSiteDate(now, timeZone);
    const todayStart = parseSiteLocalDateToMidnight(siteLocalDay, timeZone);
    const todayEnd = addDaysInSiteTimezone(todayStart, 1, timeZone);

    const todayMatchesSiteDay = today !== null && today.day === siteLocalDay;
    const effectiveToday = todayMatchesSiteDay ? today : null;
    const waitingForTodayReading = (today !== null && !todayMatchesSiteDay)
        || (today === null && (yesterday !== null || latestStoredReading !== null));

    const liveAtMs = power?.sources.liveStatusAt ? Date.parse(power.sources.liveStatusAt) : NaN;
    const powerFresh = Number.isFinite(liveAtMs)
        && +now - liveAtMs <= STORED_LIVE_MAX_AGE_MS
        && liveAtMs <= +now + 60_000;
    // Keep the most recent stored day (`today`) eligible for stale-power fallback even after
    // site-local midnight, while `effectiveToday` excludes it from today's totals and chart.
    // For sites disconnected >2 days, fall back to the server-seeded `latestStoredReading`.
    const fallbackSlot = latestSlotPower(today, now)
        ?? latestSlotPower(yesterday, now)
        ?? parseLatestStoredReading(latestStoredReading);

    const solarPower = powerFresh && power ? power.live.solarPower : (fallbackSlot?.solarPower ?? 0);
    const loadPower = powerFresh && power ? power.live.loadPower : (fallbackSlot?.loadPower ?? 0);
    const gridPower = powerFresh && power ? power.live.gridPower : (fallbackSlot?.gridPower ?? 0);
    const batteryPower = powerFresh && power ? power.live.batteryPower : (fallbackSlot?.batteryPower ?? 0);
    const batterySoC = powerFresh && power
        ? (power.stateOfCharge ?? fallbackSlot?.batterySoc ?? null)
        : (fallbackSlot?.batterySoc ?? null);
    const asOf = powerFresh ? new Date(liveAtMs) : (fallbackSlot?.timestamp ?? null);

    const hasTariff = tariffs.length > 0;
    const schedule = hasTariff ? new Schedule([...tariffs], timeZone) : null;
    const todayChartRows = dayToEnergyRows(effectiveToday, now);
    const todayTotals = sumTodayRows(todayChartRows);
    const todayPeriods = todayPeriodsFromDay(effectiveToday, schedule, now);

    const tp = schedule ? schedule.getTariffPeriod(now) : null;
    let sankeySnapshotSvg: string | null = null;
    let sankeyCumulativeSvg: string | null = null;
    if (hasTariff && tp) {
        const renderer = getRenderer(site.sankeyRenderer);
        const rates = {
            buyRate: tp.schedule.buy_rate ?? tp.season.buy_rate ?? 0,
            sellRate: tp.schedule.sell_rate ?? tp.season.sell_rate ?? 0,
        };
        const snapshot = buildSnapshotModel(
            {
                solar: solarPower / 1000,
                load: loadPower / 1000,
                battery: batteryPower / 1000,
                grid: gridPower / 1000,
            },
            { ...rates, timestamp: now, soc: batterySoC ?? undefined },
        );
        const cumulative = buildCumulativeModel(todayChartRows, {
            ...rates,
            timestamp: now,
            rangeStart: todayStart,
        });
        sankeySnapshotSvg = renderer(snapshot, 'color');
        sankeyCumulativeSvg = renderer(cumulative, 'color');
    }

    return {
        siteId: site.id,
        siteName: site.name,
        siteTimezone: timeZone,
        batterySoC,
        batteryPower,
        solarPower,
        gridPower,
        loadPower,
        asOf,
        checking,
        connectionRequired,
        unauthorized,
        waitingForTodayReading,
        today: todayPeriods,
        todayPricingUnavailable: false,
        cyclePricingUnavailable: billSummary?.currentBill.status === 'incomplete-attribution',
        todayTotals,
        todayChartRows,
        todayStart,
        todayEnd,
        now,
        hasTariff,
        loadTiming: billSummary?.loadTiming ?? null,
        sankeySnapshotSvg,
        sankeyCumulativeSvg,
    };
}

/** Seeded projection for SSR and the pre-hydration first client render. */
export function seedFromInitial(seed: LiveDetailSeed): LiveDetailViewModel {
    return buildLiveDetailView({
        site: seed.store.site,
        tariffs: seed.store.tariffs,
        today: seed.store.today,
        yesterday: seed.store.yesterday,
        power: seed.store.power,
        billSummary: seed.billSummary,
        latestStoredReading: seed.latestStoredReading ?? null,
        now: seed.now,
        checking: true,
        connectionRequired: false,
        unauthorized: false,
    });
}

/** Live projection derived from `SiteStoreState`. Falls back to `seed` until the store has hydrated or fetched data. */
export function deriveLiveDetailView(state: SiteStoreState | null, seed: LiveDetailSeed): LiveDetailViewModel {
    if (!state || (!state.hydrated && !state.power && !state.today && !state.powerSettled)) {
        return seedFromInitial(seed);
    }
    return buildLiveDetailView({
        site: state.site ?? seed.store.site,
        tariffs: state.site ? state.tariffs : seed.store.tariffs,
        today: state.today,
        yesterday: state.yesterday,
        power: state.power,
        billSummary: state.billSummary ?? seed.billSummary,
        latestStoredReading: seed.latestStoredReading ?? null,
        now: new Date(state.updatedAt),
        checking: !state.powerSettled,
        connectionRequired: state.connectionRequired,
        unauthorized: state.powerError === 'unauthorized' || state.billSummaryError === 'unauthorized',
    });
}
