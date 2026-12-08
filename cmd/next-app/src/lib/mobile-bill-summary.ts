import type { UsageData } from './energy-repo';
import { wattsToKilowatts } from './energy-utils';
import { computeLoadTiming, type LoadTimingActivePeriod, type LoadTimingView } from './load-timing';
import { buildLoadTimingTimeline, type LoadTimingTimelineSegment } from './load-timing-timeline';
import type { MobileBillPeriod } from './mobile-dashboard-contract';
import type { Schedule, TariffPeriod } from './schedule';

/**
 * The tariff timeline is consumed only for forward planning from the balance
 * snapshot. The iOS estimator accepts a balance up to 60 minutes old for its
 * forecast-free (history or flat) card, and 30 minutes with a solar forecast,
 * so the timeline must reach back an hour. A site that last reported months
 * ago would otherwise make this request resolve tariffs across the entire gap
 * between its final sample and now. Clamp the start to that usable window.
 */
export const TIMELINE_LOOKBACK_MS = 60 * 60 * 1000;

const TIMELINE_LOOKAHEAD_MS = 7 * 24 * 60 * 60 * 1000;

export function loadTimingHorizonEnd(
    now: Date,
    cycleEnd: Date,
    hasRevision: boolean,
    lookaheadDays = 7,
): Date {
    const lookaheadMs = Math.max(7, lookaheadDays) * 24 * 60 * 60 * 1000;
    return new Date(Math.max(+cycleEnd, +now + lookaheadMs + (hasRevision ? 60 * 60 * 1000 : 0)));
}

export interface MobileLoadTimingWithTimeline extends LoadTimingView {
    tariffTimeline: LoadTimingTimelineSegment[];
}

/**
 * Group TOU usage rows by `(tariffName, periodName)`, matching the web bill's
 * grouping across seasonal rates and rate plan versions while preserving
 * canonical netted costs.
 */
export function summarizeBillUsage(usage: UsageData[]): {
    estimatedCost: number | null;
    periods: MobileBillPeriod[];
} {
    const estimatedCost = usage.length > 0
        ? usage.reduce((sum, item) => sum + (item.cost ?? 0), 0)
        : null;
    const periodGroups = new Map<string, MobileBillPeriod>();
    for (const item of usage) {
        const tariffName = item.tariff?.name || 'Unknown';
        const periodName = item.touName || 'Unknown';
        const key = JSON.stringify([tariffName, periodName]);
        let period = periodGroups.get(key);
        if (!period) {
            period = { tariffName, periodName, netGridKwh: 0, cost: 0 };
            periodGroups.set(key, period);
        }
        period.netGridKwh += wattsToKilowatts(item.gridUsage);
        period.cost += item.cost ?? 0;
    }
    return {
        estimatedCost,
        periods: Array.from(periodGroups.values()),
    };
}

/**
 * Resolve the active TOU period at `now` if all periods in its season have
 * finite buy and sell rates.
 */
function resolveActiveLoadTimingPeriod(active: TariffPeriod): LoadTimingActivePeriod | null {
    const buyRate = active.schedule.buy_rate ?? active.season.buy_rate;
    const sellRate = active.schedule.sell_rate ?? active.season.sell_rate;
    const hasResolvableSeasonRates = (active.season.schedules ?? []).every((period) =>
        Number.isFinite(period.buy_rate ?? active.season.buy_rate)
        && Number.isFinite(period.sell_rate ?? active.season.sell_rate)
    );
    const hasResolvableActiveRates = hasResolvableSeasonRates
        && typeof buyRate === 'number' && Number.isFinite(buyRate)
        && typeof sellRate === 'number' && Number.isFinite(sellRate);
    return hasResolvableActiveRates
        ? { name: active.schedule.name || 'Standard', buyRate, sellRate }
        : null;
}

interface BillLoadTimingParams {
    schedule: Schedule;
    usage: UsageData[];
    now: Date;
    timezone: string;
}

export function buildBillLoadTiming({ schedule, usage, now, timezone }: BillLoadTimingParams): LoadTimingView | null {
    const active = schedule.getTariffPeriod(now);
    if (!active) return null;
    const activePeriod = resolveActiveLoadTimingPeriod(active);
    if (!activePeriod) return null;
    // The bill nets by tariff name and TOU period. A previous plan's balance
    // must stay separate even when it used the same TOU period name.
    const tariffName = active.tariff.name || 'Unknown';
    const activePlanUsage = usage.filter(item => (item.tariff?.name || 'Unknown') === tariffName);
    return computeLoadTiming(schedule, activePlanUsage, now, timezone, activePeriod);
}

/** Add the forward schedule that the iOS Smart Shift planner uses. */
export function buildMobileLoadTiming(params: BillLoadTimingParams & {
    cycleEnd: Date;
    energyDataThrough: Date | null;
    hasRevision?: boolean;
    lookaheadDays?: number;
}): MobileLoadTimingWithTimeline | null {
    const {
        schedule,
        now,
        cycleEnd,
        energyDataThrough,
        hasRevision = false,
        lookaheadDays = 7,
    } = params;
    const loadTiming = buildBillLoadTiming(params);
    if (!loadTiming) return null;

    const timelineStart = new Date(Math.max(
        energyDataThrough ? Math.min(energyDataThrough.getTime(), now.getTime()) : now.getTime(),
        now.getTime() - TIMELINE_LOOKBACK_MS,
    ));
    const sevenDaysOut = new Date(+now + TIMELINE_LOOKAHEAD_MS);
    return {
        ...loadTiming,
        tariffTimeline: buildLoadTimingTimeline(
            schedule,
            timelineStart,
            loadTimingHorizonEnd(now, cycleEnd, hasRevision, lookaheadDays),
            sevenDaysOut
        ),
    };
}
