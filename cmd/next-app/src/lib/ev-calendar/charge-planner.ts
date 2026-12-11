import { Temporal } from '@js-temporal/polyfill';
import { formatTouName } from '../format-utils';
import { resolveCarDrivingSettings, type SiteLoadProfile } from '../smart-shift-jobs';
import type {
    SmartShiftLoadTimingDTO,
    SmartShiftPlanningContextDTO,
    SmartShiftTariffSegmentDTO,
} from '../smart-shift-wasm';
import type { SolarForecastIntervalDTO } from '../solar-forecast-wasm';
import type { TripForecast } from './ev-calendar-repo';
import type { VehicleCurrentSoc } from './vehicle-soc-repo';

// Next-2-Charges optimizer for one EV job over a 10-day calendar lookahead.
// Outputs per-charge and per-day totals only (never per-trip distances, addresses, or
// coordinates) so headless surfaces (Bill Outlook, notifications, TRMNL, MCP) stay compliant
// with DPLA Attachment 6 §2.4.

export const FORECAST_HORIZON_DAYS = 10;
const HALF_HOUR_SECONDS = 30 * 60;
const DAY_MS = 86_400_000;
const LEVEL1_POWER_KW = 1.5;
const LEVEL2_POWER_KW = 9.0;
/** Extra battery buffer added above the strict D1 reserve requirement when splitting an urgent charge. */
const URGENT_CHARGE_MARGIN_FRACTION = 0.05;
/** Minimum battery kWh deferred to Charge 2 for an urgent split to be worth evaluating. */
const MIN_SPLIT_REMAINING_BATTERY_KWH = 1.0;
/**
 * Minimum savings (in tariff currency) for the same total energy required to split a pre-D1 charge
 * into an urgent top-up plus a later cheaper session, preventing extra plug-ins for tiny savings.
 */
const MIN_SPLIT_SAVINGS = 0.5;

export interface DailyDrivingTotalDTO {
    /** Site-local `YYYY-MM-DD`. */
    date: string;
    totalWallKwh: number;
    tripCount: number;
}

export interface PlannedChargeSessionDTO {
    startAt: string;
    endAt: string;
    deadlineAt: string;
    wallKwh: number;
    fromSocPct: number;
    toSocPct: number;
    periodName: string;
    estimatedCost: number;
    baselineCost: number;
    estimatedSavings: number;
    usesExportCushion: boolean;
    exportCushionKwh: number;
    gridKwh: number;
    coveredThroughDate: string;
}

export type VehicleChargePlanStatus =
    | 'planned'
    | 'covered'
    | 'no_driving'
    | 'missing_efficiency'
    | 'missing_tariff'
    | 'insufficient_time'
    | 'exceeds_capacity';

export interface VehicleChargePlanDTO {
    vehicleJobId: string;
    vehicleName: string;
    capacityKwh: number;
    targetStateOfCharge: number;
    comfortFloorPct: number;
    estimatedSoc: VehicleCurrentSoc;
    status: VehicleChargePlanStatus;
    mode: 'single_big_charge' | 'two_charges' | null;
    avoidedChargeNote: string | null;
    total10DayWallKwh: number;
    coveredDays: number;
    dailyTotals: DailyDrivingTotalDTO[];
    charge1: PlannedChargeSessionDTO | null;
    charge2: PlannedChargeSessionDTO | null;
}

interface ConsumptionEvent {
    atSec: number;
    batteryKwh: number;
}

interface DayDemand {
    date: string;
    dayStartSec: number;
    dayEndSec: number;
    tripCount: number;
    totalBatteryKwh: number;
    totalWallKwh: number;
    firstDepartureSec: number;
    consumptionEvents: ConsumptionEvent[];
}

interface ScoredWindow {
    startSec: number;
    endSec: number;
    cost: number;
    exportCushionKwh: number;
    gridKwh: number;
    periodName: string;
    remainingBanks: Map<string, number>;
}

const roundOne = (n: number) => Math.round(n * 10) / 10;
const roundTwo = (n: number) => Math.round(n * 100) / 100;

function formatShortDay(isoDate: string, timeZone: string): string {
    const [year, month, day] = isoDate.split('-').map(Number);
    const zdt = Temporal.PlainDate.from({ year, month, day }).toZonedDateTime({
        timeZone,
        plainTime: Temporal.PlainTime.from('12:00:00'),
    });
    return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(zdt.epochMilliseconds));
}

function formatClock(epochSec: number, timeZone: string): string {
    return new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
    }).format(new Date(epochSec * 1000));
}

/**
 * Extends the tariff timeline out to `targetEndSec` if `timing.tariffTimeline` stops earlier
 * (e.g. 7-day lookahead), wrapping by 7-day cycles to preserve weekday/weekend structure.
 */
function extendTariffTimeline(
    segments: readonly SmartShiftTariffSegmentDTO[],
    targetEndSec: number,
): SmartShiftTariffSegmentDTO[] {
    if (segments.length === 0) return [];
    const sorted = [...segments].sort((a, b) => a.start - b.start);
    const maxEnd = sorted[sorted.length - 1].end;
    if (maxEnd >= targetEndSec) return sorted;

    const weekSeconds = 7 * 86_400;
    const extended = [...sorted];
    const windowStart = Math.max(sorted[0].start, maxEnd - weekSeconds);
    const template = sorted.filter(s => s.end > windowStart);
    if (template.length === 0) return sorted;

    let shift = weekSeconds;
    while (maxEnd + shift - weekSeconds < targetEndSec && shift <= weekSeconds * 3) {
        for (const seg of template) {
            const start = Math.max(maxEnd + shift - weekSeconds, seg.start + shift);
            const end = Math.min(targetEndSec, seg.end + shift);
            if (end > start) {
                extended.push({ ...seg, start, end });
            }
        }
        shift += weekSeconds;
    }
    return extended.sort((a, b) => a.start - b.start);
}

function bankKey(tariffName: string | undefined, periodKey: string): string {
    return `${tariffName || 'Unknown'}\u0000${periodKey}`;
}

/** Projects period net-export banks forward from `nowSec` using the household pattern and solar forecast. */
function projectPeriodBanks(params: {
    timing: SmartShiftLoadTimingDTO;
    timeline: readonly SmartShiftTariffSegmentDTO[];
    context: SmartShiftPlanningContextDTO | null;
    intervals: readonly SolarForecastIntervalDTO[] | null;
    nowSec: number;
    billingCycleEndSec: number;
    timeZone: string;
}): Map<string, number> {
    const banks = new Map<string, number>();
    const activeSeg = params.timeline.find(s => s.start <= params.nowSec && params.nowSec < s.end)
        ?? params.timeline[0];
    const activeTariffName = activeSeg?.tariffName || 'Unknown';
    for (const p of params.timing.pricingPeriods) {
        banks.set(bankKey(activeTariffName, p.name), p.cycleNetExportKwh);
    }
    for (const p of params.timing.periods) {
        const key = bankKey(activeTariffName, p.name);
        if (!banks.has(key)) banks.set(key, p.cycleNetExportKwh);
    }

    if (!params.context || params.context.slots.length === 0) return banks;

    const slotByMinute = new Map(params.context.slots.map(s => [s.localMinute, s]));
    const forecastBySec = new Map<number, number>();
    for (const iv of params.intervals ?? []) {
        forecastBySec.set(iv.periodStart, iv.powerKw);
    }

    const projectionEndSec = Math.min(
        params.billingCycleEndSec > params.nowSec ? params.billingCycleEndSec : params.nowSec + 7 * 86_400,
        params.nowSec + FORECAST_HORIZON_DAYS * 86_400,
    );

    const startAligned = Math.ceil(params.nowSec / HALF_HOUR_SECONDS) * HALF_HOUR_SECONDS;
    for (let t = startAligned; t < projectionEndSec; t += HALF_HOUR_SECONDS) {
        const seg = params.timeline.find(s => s.start <= t && t < s.end);
        if (!seg) continue;
        const zdt = Temporal.Instant.fromEpochMilliseconds(t * 1000).toZonedDateTimeISO(params.timeZone);
        const minute = zdt.hour * 60 + Math.floor(zdt.minute / 30) * 30;
        const slot = slotByMinute.get(minute);
        if (!slot) continue;

        let netExportKw = slot.gridNetExportKw ?? 0;
        const pvKw = forecastBySec.get(t);
        if (pvKw !== undefined && slot.homeKw !== null && slot.homeKw !== undefined) {
            const batteryKw = slot.batteryNetChargeKw ?? 0;
            netExportKw = pvKw - slot.homeKw - batteryKw;
        }
        const key = bankKey(seg.tariffName, seg.periodKey);
        const current = banks.get(key) ?? 0;
        banks.set(key, current + netExportKw * 0.5);
    }

    return banks;
}

/** Travel-adjusted departure time (seconds); falls back to event start when `departAt` is absent. */
function tripAwayStartSec(trip: TripForecast): number {
    const startSec = Math.floor(Date.parse(trip.startAt) / 1000);
    if (!trip.departAt) return startSec;
    const departSec = Math.floor(Date.parse(trip.departAt) / 1000);
    return Number.isFinite(departSec) ? Math.min(departSec, startSec) : startSec;
}

/** Travel-adjusted home return time (seconds); falls back to event end when `returnAt` is absent. */
function tripAwayEndSec(trip: TripForecast): number {
    const endSec = Math.floor(Date.parse(trip.endAt) / 1000);
    if (!trip.returnAt) return endSec;
    const returnSec = Math.floor(Date.parse(trip.returnAt) / 1000);
    return Number.isFinite(returnSec) ? Math.max(returnSec, endSec) : endSec;
}

function buildDailyDemands(params: {
    now: Temporal.Instant;
    timeZone: string;
    trips: readonly TripForecast[];
    vehicleJobId: string;
    efficiencyMiPerKwh: number;
    chargingEfficiency: number;
    dailyBaselineMiles: number;
    /** Confirmed non-drift anchor (`source !== 'estimated_drift'`) so mid-trip corrections exclude the outbound leg. */
    confirmedAnchorMs?: number;
}): { dailyDemands: DayDemand[]; planningDemands: DayDemand[] } {
    const nowZdt = params.now.toZonedDateTimeISO(params.timeZone);
    const today = nowZdt.toPlainDate();
    const todayStr = today.toString();
    const nowMs = params.now.epochMilliseconds;
    const nowSec = Math.floor(nowMs / 1000);
    const confirmedMs = params.confirmedAnchorMs ?? Number.NaN;
    const effectiveTripWallKwh = (trip: TripForecast): number => {
        const wallKwh = trip.estimatedWallKwh ?? 0;
        const eventStartMs = Date.parse(trip.startAt);
        const isMidTripCorrection =
            Number.isFinite(confirmedMs)
            && Number.isFinite(eventStartMs)
            && confirmedMs > eventStartMs
            && confirmedMs <= tripAwayEndSec(trip) * 1000;
        if (!isMidTripCorrection) return wallKwh;
        if (trip.returnWallKwh !== undefined && trip.returnWallKwh !== null) {
            return Math.min(wallKwh, Math.max(0, trip.returnWallKwh));
        }
        return wallKwh * 0.5;
    };

    const activeTripsByDate = new Map<string, TripForecast[]>();
    for (const trip of params.trips) {
        if (trip.vehicleJobId !== params.vehicleJobId) continue;
        if (trip.excluded || trip.skipReason !== null || trip.estimatedWallKwh === null) continue;
        if (tripAwayEndSec(trip) * 1000 <= nowMs) continue;
        // Carry unfinished trips that started before today onto today's forecast demand.
        const effectiveDate = trip.date < todayStr ? todayStr : trip.date;
        const list = activeTripsByDate.get(effectiveDate) ?? [];
        list.push(trip);
        activeTripsByDate.set(effectiveDate, list);
    }

    const dailyDemands: DayDemand[] = [];
    const planningDemands: DayDemand[] = [];
    for (let offset = 0; offset < FORECAST_HORIZON_DAYS; offset += 1) {
        const plainDate = today.add({ days: offset });
        const date = plainDate.toString();
        const dayStartZdt = plainDate.toZonedDateTime({ timeZone: params.timeZone });
        const dayEndZdt = plainDate.add({ days: 1 }).toZonedDateTime({ timeZone: params.timeZone });
        const dayStartSec = Math.floor(dayStartZdt.epochMilliseconds / 1000);
        const dayEndSec = Math.floor(dayEndZdt.epochMilliseconds / 1000);

        const dayTrips = [...(activeTripsByDate.get(date) ?? [])].sort(
            (a, b) => tripAwayStartSec(a) - tripAwayStartSec(b) || tripAwayEndSec(a) - tripAwayEndSec(b),
        );
        const tripWallKwh = dayTrips.reduce((sum, t) => sum + effectiveTripWallKwh(t), 0);
        const tripBatteryKwh = tripWallKwh * params.chargingEfficiency;

        const remainingDayFraction = offset === 0
            ? Math.max(0, (dayEndZdt.epochMilliseconds - nowMs) / DAY_MS)
            : 1;
        const baselineBatteryKwh = params.dailyBaselineMiles > 0
            ? (params.dailyBaselineMiles * remainingDayFraction) / params.efficiencyMiPerKwh
            : 0;
        const baselineWallKwh = baselineBatteryKwh / params.chargingEfficiency;

        let firstDepartureSec = dayStartSec + 8 * 3600;
        if (dayTrips.length > 0) {
            const futureStarts = dayTrips
                .map(t => tripAwayStartSec(t))
                .filter(startSec => startSec > nowSec);
            firstDepartureSec = futureStarts.length > 0 ? Math.min(...futureStarts) : nowSec;
        } else if (firstDepartureSec <= nowSec) {
            // Remaining baseline-only driving today is spread across the rest of the day, so keep
            // a future end-of-day deadline instead of collapsing the charging window to zero.
            firstDepartureSec = Math.max(nowSec, dayEndSec);
        }

        const consumptionEvents: ConsumptionEvent[] = dayTrips.map(t => ({
            atSec: tripAwayEndSec(t),
            batteryKwh: effectiveTripWallKwh(t) * params.chargingEfficiency,
        }));
        if (baselineBatteryKwh > 0) {
            consumptionEvents.push({ atSec: dayEndSec, batteryKwh: baselineBatteryKwh });
        }
        consumptionEvents.sort((a, b) => a.atSec - b.atSec);

        const fullDay: DayDemand = {
            date,
            dayStartSec,
            dayEndSec,
            tripCount: dayTrips.length,
            totalBatteryKwh: tripBatteryKwh + baselineBatteryKwh,
            totalWallKwh: tripWallKwh + baselineWallKwh,
            firstDepartureSec,
            consumptionEvents,
        };
        dailyDemands.push(fullDay);

        // Split a day with multiple unchained trip blocks separated by an at-home gap so a
        // same-day recharge between trips can satisfy demand without tripping exceeds_capacity.
        const blocks: TripForecast[][] = [];
        for (const trip of dayTrips) {
            const currentBlock = blocks[blocks.length - 1];
            const prevTrip = currentBlock?.[currentBlock.length - 1];
            const prevEndSec = prevTrip ? tripAwayEndSec(prevTrip) : 0;
            const startSec = tripAwayStartSec(trip);
            if (currentBlock && (trip.chainedFromPrevious || startSec <= prevEndSec + 300)) {
                currentBlock.push(trip);
            } else {
                blocks.push([trip]);
            }
        }
        if (blocks.length === 0) {
            planningDemands.push(fullDay);
            continue;
        }
        const splitPostTripBaseline = baselineBatteryKwh > 0 && dayEndSec > nowSec;
        if (blocks.length === 1 && !splitPostTripBaseline) {
            planningDemands.push(fullDay);
            continue;
        }
        for (let b = 0; b < blocks.length; b += 1) {
            const block = blocks[b];
            const isLast = b === blocks.length - 1;
            const includeBaseline = isLast && !splitPostTripBaseline && baselineBatteryKwh > 0;
            const blockWallKwh = block.reduce((sum, t) => sum + effectiveTripWallKwh(t), 0);
            const blockBatteryKwh = blockWallKwh * params.chargingEfficiency;
            const blockFutureStarts = block
                .map(t => tripAwayStartSec(t))
                .filter(s => s > nowSec);
            const blockDepartureSec = blockFutureStarts.length > 0 ? Math.min(...blockFutureStarts) : nowSec;
            const blockEvents: ConsumptionEvent[] = block.map(t => ({
                atSec: tripAwayEndSec(t),
                batteryKwh: effectiveTripWallKwh(t) * params.chargingEfficiency,
            }));
            if (includeBaseline) {
                blockEvents.push({ atSec: dayEndSec, batteryKwh: baselineBatteryKwh });
            }
            blockEvents.sort((a, bEv) => a.atSec - bEv.atSec);
            planningDemands.push({
                date,
                dayStartSec,
                dayEndSec,
                tripCount: block.length,
                totalBatteryKwh: blockBatteryKwh + (includeBaseline ? baselineBatteryKwh : 0),
                totalWallKwh: blockWallKwh + (includeBaseline ? baselineWallKwh : 0),
                firstDepartureSec: blockDepartureSec,
                consumptionEvents: blockEvents,
            });
        }
        if (splitPostTripBaseline) {
            planningDemands.push({
                date,
                dayStartSec,
                dayEndSec,
                tripCount: 0,
                totalBatteryKwh: baselineBatteryKwh,
                totalWallKwh: baselineWallKwh,
                firstDepartureSec: dayEndSec,
                consumptionEvents: [{ atSec: dayEndSec, batteryKwh: baselineBatteryKwh }],
            });
        }
    }
    return { dailyDemands, planningDemands };
}

function findFirstDeadline(
    demands: readonly DayDemand[],
    startIndex: number,
    startingBatteryKwh: number,
    floorKwh: number,
): number | null {
    let running = startingBatteryKwh;
    for (let i = startIndex; i < demands.length; i += 1) {
        running -= demands[i].totalBatteryKwh;
        if (running < floorKwh - 1e-6) {
            return i;
        }
    }
    return null;
}

function scoreWindow(params: {
    startSec: number;
    wallKwh: number;
    durationSec: number;
    timeline: readonly SmartShiftTariffSegmentDTO[];
    initialBanks: ReadonlyMap<string, number>;
    ratesByKey: ReadonlyMap<string, { buyRate: number; sellRate: number; name: string }>;
    billingCycleEndSec: number;
}): ScoredWindow | null {
    if (params.wallKwh <= 0 || params.durationSec <= 0) return null;
    const endSec = params.startSec + params.durationSec;
    const banks = new Map(params.initialBanks);
    const powerKw = params.wallKwh / (params.durationSec / 3600);

    let cost = 0;
    let exportCushionKwh = 0;
    let gridKwh = 0;
    const kwhByPeriod = new Map<string, number>();

    for (const seg of params.timeline) {
        if (seg.end <= params.startSec || seg.start >= endSec) continue;
        const overlapStart = Math.max(seg.start, params.startSec);
        const overlapEnd = Math.min(seg.end, endSec);
        const overlapSec = overlapEnd - overlapStart;
        if (overlapSec <= 0) continue;

        // Current-cycle export cushions expire at billingCycleEndSec: energy drawn after the
        // boundary is priced at the grid rate and does not consume current-cycle banks.
        const inCycleSec = Math.max(0, Math.min(overlapEnd, params.billingCycleEndSec) - overlapStart);
        const afterCycleSec = overlapSec - inCycleSec;
        const drawnInCycle = powerKw * (inCycleSec / 3600);
        const drawnAfterCycle = powerKw * (afterCycleSec / 3600);

        if (drawnInCycle > 0) {
            const key = bankKey(seg.tariffName, seg.periodKey);
            const availableBank = Math.max(0, banks.get(key) ?? 0);
            const fromBank = Math.min(drawnInCycle, availableBank);
            const fromGrid = drawnInCycle - fromBank;
            banks.set(key, (banks.get(key) ?? 0) - drawnInCycle);
            cost += fromBank * seg.sellRate + fromGrid * seg.buyRate;
            exportCushionKwh += fromBank;
            gridKwh += fromGrid;
        }
        if (drawnAfterCycle > 0) {
            cost += drawnAfterCycle * seg.buyRate;
            gridKwh += drawnAfterCycle;
        }
        kwhByPeriod.set(seg.name, (kwhByPeriod.get(seg.name) ?? 0) + drawnInCycle + drawnAfterCycle);
    }

    if (kwhByPeriod.size === 0) return null;

    let dominantPeriod = '';
    let maxKwh = -1;
    for (const [name, kwh] of kwhByPeriod.entries()) {
        if (kwh > maxKwh) {
            maxKwh = kwh;
            dominantPeriod = name;
        }
    }

    return {
        startSec: params.startSec,
        endSec,
        cost: roundTwo(cost),
        exportCushionKwh: roundOne(exportCushionKwh),
        gridKwh: roundOne(gridKwh),
        periodName: formatTouName(dominantPeriod),
        remainingBanks: banks,
    };
}

interface AwayInterval {
    startSec: number;
    endSec: number;
}

function overlapsAway(startSec: number, endSec: number, awayIntervals: readonly AwayInterval[]): boolean {
    return awayIntervals.some(away => away.startSec < endSec && away.endSec > startSec);
}

function maxContiguousHomeDurationSec(
    earliestStartSec: number,
    deadlineSec: number,
    awayIntervals: readonly AwayInterval[],
): number {
    if (deadlineSec <= earliestStartSec) return 0;
    const clamped = awayIntervals
        .filter(interval => interval.endSec > earliestStartSec && interval.startSec < deadlineSec)
        .map(interval => ({
            startSec: Math.max(earliestStartSec, interval.startSec),
            endSec: Math.min(deadlineSec, interval.endSec),
        }))
        .sort((a, b) => a.startSec - b.startSec);

    let maxGap = 0;
    let cursor = earliestStartSec;
    for (const interval of clamped) {
        if (interval.startSec > cursor) {
            maxGap = Math.max(maxGap, interval.startSec - cursor);
        }
        cursor = Math.max(cursor, interval.endSec);
    }
    if (deadlineSec > cursor) {
        maxGap = Math.max(maxGap, deadlineSec - cursor);
    }
    return maxGap;
}

function findBestWindow(params: {
    earliestStartSec: number;
    deadlineSec: number;
    wallKwh: number;
    powerKw: number;
    timeline: readonly SmartShiftTariffSegmentDTO[];
    initialBanks: ReadonlyMap<string, number>;
    ratesByKey: ReadonlyMap<string, { buyRate: number; sellRate: number; name: string }>;
    billingCycleEndSec: number;
    awayIntervals?: readonly AwayInterval[];
}): { best: ScoredWindow; baseline: ScoredWindow } | null {
    const durationSec = Math.max(300, Math.round((params.wallKwh / params.powerKw) * 3600));
    const latestStartSec = params.deadlineSec - durationSec;
    if (latestStartSec < params.earliestStartSec) return null;

    const away = params.awayIntervals ?? [];
    const firstGrid = Math.ceil(params.earliestStartSec / HALF_HOUR_SECONDS) * HALF_HOUR_SECONDS;
    const candidateSet = new Set<number>([params.earliestStartSec, latestStartSec]);
    for (let t = firstGrid; t <= latestStartSec; t += HALF_HOUR_SECONDS) {
        candidateSet.add(t);
    }
    for (const trip of away) {
        if (trip.endSec >= params.earliestStartSec && trip.endSec <= latestStartSec) {
            candidateSet.add(trip.endSec);
        }
        const beforeTrip = trip.startSec - durationSec;
        if (beforeTrip >= params.earliestStartSec && beforeTrip <= latestStartSec) {
            candidateSet.add(beforeTrip);
        }
    }
    const candidates = [...candidateSet]
        .filter(startSec => !overlapsAway(startSec, startSec + durationSec, away))
        .sort((a, b) => a - b);
    if (candidates.length === 0) return null;

    const baselineStartSec = candidates[candidates.length - 1];
    const baseline = scoreWindow({
        startSec: baselineStartSec,
        wallKwh: params.wallKwh,
        durationSec,
        timeline: params.timeline,
        initialBanks: params.initialBanks,
        ratesByKey: params.ratesByKey,
        billingCycleEndSec: params.billingCycleEndSec,
    });
    if (!baseline) return null;

    let best = baseline;
    for (const startSec of candidates) {
        const scored = scoreWindow({
            startSec,
            wallKwh: params.wallKwh,
            durationSec,
            timeline: params.timeline,
            initialBanks: params.initialBanks,
            ratesByKey: params.ratesByKey,
            billingCycleEndSec: params.billingCycleEndSec,
        });
        if (!scored) continue;
        // Earliest start wins ties within $0.005.
        if (scored.cost < best.cost - 0.005 || (Math.abs(scored.cost - best.cost) <= 0.005 && scored.startSec < best.startSec)) {
            best = scored;
        }
    }

    return { best, baseline };
}

function buildChargeSessionDTO(params: {
    result: { best: ScoredWindow; baseline: ScoredWindow };
    deadlineSec: number;
    wallKwh: number;
    fromSocPct: number;
    toSocPct: number;
    coveredThroughDate: string;
}): PlannedChargeSessionDTO {
    const { best, baseline } = params.result;
    return {
        startAt: new Date(best.startSec * 1000).toISOString(),
        endAt: new Date(best.endSec * 1000).toISOString(),
        deadlineAt: new Date(params.deadlineSec * 1000).toISOString(),
        wallKwh: roundOne(params.wallKwh),
        fromSocPct: Math.round(params.fromSocPct),
        toSocPct: Math.round(params.toSocPct),
        periodName: best.periodName,
        estimatedCost: best.cost,
        baselineCost: baseline.cost,
        estimatedSavings: Math.max(0, roundTwo(baseline.cost - best.cost)),
        usesExportCushion: best.exportCushionKwh >= 0.1,
        exportCushionKwh: best.exportCushionKwh,
        gridKwh: best.gridKwh,
        coveredThroughDate: params.coveredThroughDate,
    };
}

function collectConsumptionEvents(demands: readonly DayDemand[]): ConsumptionEvent[] {
    return demands
        .flatMap(day => day.consumptionEvents)
        .sort((a, b) => a.atSec - b.atSec);
}

function batteryAtTime(
    demands: readonly DayDemand[],
    initialBatteryKwh: number,
    atSec: number,
): number {
    let running = initialBatteryKwh;
    for (const ev of collectConsumptionEvents(demands)) {
        if (ev.atSec <= atSec) {
            running -= ev.batteryKwh;
        }
    }
    return Math.max(0, running);
}

/**
 * Earliest timestamp `>= earliestSec` when enough intervening driving has occurred that adding
 * `addBatteryKwh` fits within `headroomCeilingKwh` (never exceeding battery capacity).
 */
function earliestStartWithHeadroomSec(
    demands: readonly DayDemand[],
    earliestSec: number,
    batteryAfterCharge1Kwh: number,
    addBatteryKwh: number,
    headroomCeilingKwh: number,
): number {
    const events = collectConsumptionEvents(demands);
    let running = batteryAfterCharge1Kwh;
    let candidate = earliestSec;
    for (const ev of events) {
        if (ev.atSec <= candidate) {
            running -= ev.batteryKwh;
        }
    }
    if (running + addBatteryKwh <= headroomCeilingKwh + 1e-6) {
        return candidate;
    }
    for (const ev of events) {
        if (ev.atSec <= candidate) continue;
        candidate = ev.atSec;
        running -= ev.batteryKwh;
        if (running + addBatteryKwh <= headroomCeilingKwh + 1e-6) {
            return candidate;
        }
    }
    return candidate;
}

function coveredThroughDateFrom(
    demands: readonly DayDemand[],
    afterDayIndex: number,
    batteryAfterChargeKwh: number,
    floorKwh: number,
): string {
    let running = batteryAfterChargeKwh;
    let lastCovered = demands[Math.min(afterDayIndex, demands.length - 1)]?.date ?? demands[0].date;
    for (let i = afterDayIndex; i < demands.length; i += 1) {
        running -= demands[i].totalBatteryKwh;
        if (running < floorKwh - 1e-6) break;
        lastCovered = demands[i].date;
    }
    return lastCovered;
}

/**
 * Plans the next 2 charges (or 1 larger pre-charge when cheaper than 2 smaller charges) for
 * a single EV job over the rolling 10-day forecast.
 */
export function planVehicleCharges(params: {
    car: SiteLoadProfile;
    estimatedSoc: VehicleCurrentSoc;
    trips: readonly TripForecast[];
    timing: SmartShiftLoadTimingDTO | null;
    context: SmartShiftPlanningContextDTO | null;
    intervals: readonly SolarForecastIntervalDTO[] | null;
    now: Date;
    billingCycleEndSec: number;
    timeZone: string;
    /** Optional mutable ref carrying remaining site export-cushion banks across multiple cars. */
    sharedBanksRef?: { current: Map<string, number> | null };
    /** Latest confirmed non-drift anchor so mid-trip corrections survive intervening baseline drift. */
    confirmedAnchor?: { recordedAt: string; source?: string } | null;
}): VehicleChargePlanDTO {
    const settings = params.car.carSettings!;
    const driving = resolveCarDrivingSettings(settings);
    const basePlan: Omit<VehicleChargePlanDTO, 'status' | 'mode' | 'avoidedChargeNote' | 'charge1' | 'charge2' | 'dailyTotals' | 'total10DayWallKwh' | 'coveredDays'> = {
        vehicleJobId: params.car.id,
        vehicleName: params.car.name,
        capacityKwh: settings.capacityKwh,
        targetStateOfCharge: settings.targetStateOfCharge,
        comfortFloorPct: driving.comfortFloorPct,
        estimatedSoc: params.estimatedSoc,
    };

    if (!driving.efficiencyMiPerKwh || driving.efficiencyMiPerKwh <= 0) {
        return {
            ...basePlan,
            status: 'missing_efficiency',
            mode: null,
            avoidedChargeNote: null,
            total10DayWallKwh: 0,
            coveredDays: 0,
            dailyTotals: [],
            charge1: null,
            charge2: null,
        };
    }

    const nowInstant = Temporal.Instant.fromEpochMilliseconds(params.now.getTime());
    const nowSec = Math.floor(params.now.getTime() / 1000);
    const isDirectMeasurement = (source?: string) =>
        source !== 'estimated_drift' && source !== 'detected_charge';
    const confirmedAnchorMs = (() => {
        if (params.confirmedAnchor && isDirectMeasurement(params.confirmedAnchor.source ?? 'manual')) {
            return Date.parse(params.confirmedAnchor.recordedAt);
        }
        if (isDirectMeasurement(params.estimatedSoc.source)) {
            return Date.parse(params.estimatedSoc.recordedAt);
        }
        return Number.NaN;
    })();
    const { dailyDemands, planningDemands: demands } = buildDailyDemands({
        now: nowInstant,
        timeZone: params.timeZone,
        trips: params.trips,
        vehicleJobId: params.car.id,
        efficiencyMiPerKwh: driving.efficiencyMiPerKwh,
        chargingEfficiency: driving.chargingEfficiency,
        dailyBaselineMiles: driving.dailyBaselineMiles,
        confirmedAnchorMs,
    });

    const dailyTotals: DailyDrivingTotalDTO[] = dailyDemands.map(d => ({
        date: d.date,
        totalWallKwh: roundOne(d.totalWallKwh),
        tripCount: d.tripCount,
    }));
    const total10DayWallKwh = roundOne(dailyDemands.reduce((sum, d) => sum + d.totalWallKwh, 0));

    const currentBatteryKwh = (params.estimatedSoc.socPct / 100) * settings.capacityKwh;
    const floorKwh = (driving.comfortFloorPct / 100) * settings.capacityKwh;
    const targetKwh = (settings.targetStateOfCharge / 100) * settings.capacityKwh;

    const d1Index = params.estimatedSoc.socPct < driving.comfortFloorPct
        ? 0
        : findFirstDeadline(demands, 0, currentBatteryKwh, floorKwh);

    if (d1Index === null) {
        return {
            ...basePlan,
            status: total10DayWallKwh > 0 ? 'covered' : 'no_driving',
            mode: null,
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays: FORECAST_HORIZON_DAYS,
            dailyTotals,
            charge1: null,
            charge2: null,
        };
    }

    const coveredDays = Math.max(0, dailyDemands.findIndex(d => d.date === demands[d1Index].date));
    if (!params.timing || !params.timing.hasTariff || params.timing.tariffTimeline.length === 0) {
        return {
            ...basePlan,
            status: 'missing_tariff',
            mode: null,
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays,
            dailyTotals,
            charge1: null,
            charge2: null,
        };
    }

    const horizonEndSec = demands[demands.length - 1].dayEndSec;
    const timeline = extendTariffTimeline(params.timing.tariffTimeline, horizonEndSec);
    const ratesByKey = new Map<string, { buyRate: number; sellRate: number; name: string }>();
    for (const seg of timeline) {
        if (!ratesByKey.has(seg.periodKey)) {
            ratesByKey.set(seg.periodKey, { buyRate: seg.buyRate, sellRate: seg.sellRate, name: seg.name });
        }
    }
    const initialBanks = params.sharedBanksRef?.current
        ? new Map(params.sharedBanksRef.current)
        : projectPeriodBanks({
            timing: params.timing,
            timeline,
            context: params.context,
            intervals: params.intervals,
            nowSec,
            billingCycleEndSec: params.billingCycleEndSec,
            timeZone: params.timeZone,
        });
    const commitBanks = (remaining: Map<string, number>) => {
        if (params.sharedBanksRef) {
            params.sharedBanksRef.current = new Map(remaining);
        }
    };
    const powerKw = settings.chargingLevel === 'level1' ? LEVEL1_POWER_KW : LEVEL2_POWER_KW;
    const rawAway = params.trips
        .filter(t => t.vehicleJobId === params.car.id && !t.excluded && t.skipReason === null)
        .map(t => ({
            startSec: tripAwayStartSec(t),
            endSec: tripAwayEndSec(t),
            chainedFromPrevious: t.chainedFromPrevious,
        }))
        .filter(interval => Number.isFinite(interval.startSec) && Number.isFinite(interval.endSec) && interval.endSec > interval.startSec)
        .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    const awayIntervals: AwayInterval[] = [];
    for (const interval of rawAway) {
        const prev = awayIntervals[awayIntervals.length - 1];
        if (prev && (interval.chainedFromPrevious || interval.startSec <= prev.endSec)) {
            prev.endSec = Math.max(prev.endSec, interval.endSec);
        } else {
            awayIntervals.push({ startSec: interval.startSec, endSec: interval.endSec });
        }
    }

    // 1. Evaluate a full top-up up to targetStateOfCharge before D1.
    // If SoC is already below the comfort floor and today's default departure time has passed with
    // no remaining trips today, plan a recovery charge before the next trip day (or tomorrow morning).
    let d1DeadlineSec = demands[d1Index].firstDepartureSec;
    if (d1Index === 0 && params.estimatedSoc.socPct < driving.comfortFloorPct && demands[0].tripCount === 0) {
        const nextTripDay = demands.find((d, idx) => idx > 0 && d.tripCount > 0);
        const recoveryDeadline = nextTripDay ? nextTripDay.firstDepartureSec : demands[0].dayEndSec + 8 * 3600;
        d1DeadlineSec = Math.max(d1DeadlineSec, recoveryDeadline);
    }
    const batteryBeforeD1 = currentBatteryKwh - demands.slice(0, d1Index).reduce((s, d) => s + d.totalBatteryKwh, 0);
    const minNeededForD1Battery = Math.max(0, floorKwh - (batteryBeforeD1 - demands[d1Index].totalBatteryKwh));
    const maxAddToFullBeforeD1 = Math.max(0, settings.capacityKwh - Math.max(0, batteryBeforeD1));
    if (minNeededForD1Battery > maxAddToFullBeforeD1 + 1e-6) {
        return {
            ...basePlan,
            status: 'exceeds_capacity',
            mode: null,
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays,
            dailyTotals,
            charge1: null,
            charge2: null,
        };
    }
    // Size Charge 1 against the battery level approaching D1 (not a tiny same-day top-up when
    // D1 is days away), so the planner waits until the car actually has meaningful headroom
    // instead of nagging to plug in tonight for a 10% top-up.
    const desiredTargetBeforeD1 = Math.max(0, targetKwh - Math.max(0, batteryBeforeD1));
    let bigAddBatteryKwh = Math.min(
        maxAddToFullBeforeD1,
        Math.max(minNeededForD1Battery, desiredTargetBeforeD1),
    );
    let bigWallKwh = bigAddBatteryKwh / driving.chargingEfficiency;

    const charge1HeadroomCeiling = Math.min(
        settings.capacityKwh,
        Math.max(targetKwh, Math.max(0, batteryBeforeD1) + bigAddBatteryKwh),
    );
    let charge1EarliestSec = earliestStartWithHeadroomSec(
        demands,
        nowSec,
        currentBatteryKwh,
        bigAddBatteryKwh,
        charge1HeadroomCeiling,
    );
    const maxWallForHomeDuration = (homeSec: number) => (
        homeSec >= 300 ? Math.floor(((homeSec / 3600) * powerKw) * 10000) / 10000 : 0
    );
    let maxFeasibleWallKwhBeforeD1 = maxWallForHomeDuration(
        maxContiguousHomeDurationSec(charge1EarliestSec, d1DeadlineSec, awayIntervals),
    );
    const minNeededWallForD1 = minNeededForD1Battery / driving.chargingEfficiency;
    if (bigWallKwh > maxFeasibleWallKwhBeforeD1) {
        if (maxFeasibleWallKwhBeforeD1 < minNeededWallForD1 - 1e-6) {
            const minHeadroomCeiling = Math.min(
                settings.capacityKwh,
                Math.max(targetKwh, Math.max(0, batteryBeforeD1) + minNeededForD1Battery),
            );
            const minEarliestSec = earliestStartWithHeadroomSec(
                demands,
                nowSec,
                currentBatteryKwh,
                minNeededForD1Battery,
                minHeadroomCeiling,
            );
            if (minEarliestSec < charge1EarliestSec) {
                const retryMaxWall = maxWallForHomeDuration(
                    maxContiguousHomeDurationSec(minEarliestSec, d1DeadlineSec, awayIntervals),
                );
                if (retryMaxWall >= minNeededWallForD1 - 1e-6) {
                    const headroomAtRetry = Math.max(
                        minNeededForD1Battery,
                        minHeadroomCeiling - batteryAtTime(demands, currentBatteryKwh, minEarliestSec),
                    );
                    charge1EarliestSec = minEarliestSec;
                    maxFeasibleWallKwhBeforeD1 = Math.min(
                        retryMaxWall,
                        headroomAtRetry / driving.chargingEfficiency,
                    );
                }
            }
        }
        if (maxFeasibleWallKwhBeforeD1 >= minNeededWallForD1 - 1e-6 && maxFeasibleWallKwhBeforeD1 > 0.1) {
            bigWallKwh = maxFeasibleWallKwhBeforeD1;
            bigAddBatteryKwh = bigWallKwh * driving.chargingEfficiency;
        } else {
            return {
                ...basePlan,
                status: 'insufficient_time',
                mode: null,
                avoidedChargeNote: null,
                total10DayWallKwh,
                coveredDays,
                dailyTotals,
                charge1: null,
                charge2: null,
            };
        }
    }

    let bigWindow = findBestWindow({
        earliestStartSec: charge1EarliestSec,
        deadlineSec: d1DeadlineSec,
        wallKwh: bigWallKwh,
        powerKw,
        timeline,
        initialBanks,
        ratesByKey,
        billingCycleEndSec: params.billingCycleEndSec,
        awayIntervals,
    });
    if (!bigWindow) {
        return {
            ...basePlan,
            status: 'insufficient_time',
            mode: null,
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays,
            dailyTotals,
            charge1: null,
            charge2: null,
        };
    }

    // Account for driving that completes before Charge 1 starts so Charge 1 is sized and labeled
    // against the battery level when the car actually plugs in.
    let batteryAtCharge1Start = batteryAtTime(demands, currentBatteryKwh, bigWindow.best.startSec);
    if (batteryAtCharge1Start < currentBatteryKwh - 0.1) {
        const desiredAtStart = Math.min(
            settings.capacityKwh - batteryAtCharge1Start,
            Math.max(minNeededForD1Battery, targetKwh - batteryAtCharge1Start),
        );
        const desiredWallAtStart = desiredAtStart / driving.chargingEfficiency;
        if (desiredWallAtStart > bigWallKwh + 0.1 && desiredWallAtStart <= maxFeasibleWallKwhBeforeD1) {
            const resized = findBestWindow({
                earliestStartSec: bigWindow.best.startSec,
                deadlineSec: d1DeadlineSec,
                wallKwh: desiredWallAtStart,
                powerKw,
                timeline,
                initialBanks,
                ratesByKey,
                billingCycleEndSec: params.billingCycleEndSec,
                awayIntervals,
            });
            if (resized) {
                bigWindow = resized;
                bigAddBatteryKwh = desiredAtStart;
                bigWallKwh = desiredWallAtStart;
                batteryAtCharge1Start = batteryAtTime(demands, currentBatteryKwh, bigWindow.best.startSec);
            }
        }
    }
    const bigFromSocPct = Math.max(0, (batteryAtCharge1Start / settings.capacityKwh) * 100);
    const bigToSocPct = Math.min(100, bigFromSocPct + (bigAddBatteryKwh / settings.capacityKwh) * 100);

    // 2. Compare the full pre-D1 charge against an urgent split: a small Charge 1 covering D1
    // (plus a small margin, or any subsequent trips before a cheaper window) followed by Charge 2
    // up to target in the cheapest feasible window after the trip. Evaluated across all branches,
    // including when d2BigIndex is set and when the small charge alone covers all 10 days.
    interface SplitCandidate {
        small1BatteryKwh: number;
        small1WallKwh: number;
        small1Window: { best: ScoredWindow; baseline: ScoredWindow };
        small2BatteryKwh: number;
        small2WallKwh: number;
        small2Window: { best: ScoredWindow; baseline: ScoredWindow };
        small2DeadlineSec: number;
        d2SmallIndex: number | null;
        batteryAtD2Small: number | null;
        splitSavings: number;
    }

    let bestSplit: SplitCandidate | null = null;
    let avoidedMidWeekCandidate: SplitCandidate | null = null;
    let prevMinNeeded = -1;

    // Determine the buy-rate range available before D1 so we keep today's single-charge behavior
    // whenever the full pre-D1 charge already fits inside a cheaper pre-D1 window (e.g. weekday
    // Off-Peak when On-Peak also occurs before D1) rather than splitting to chase a weekend rate.
    let minPreD1BuyRate = Infinity;
    let maxPreD1BuyRate = -Infinity;
    for (const seg of timeline) {
        if (seg.end <= charge1EarliestSec || seg.start >= d1DeadlineSec) continue;
        minPreD1BuyRate = Math.min(minPreD1BuyRate, seg.buyRate);
        maxPreD1BuyRate = Math.max(maxPreD1BuyRate, seg.buyRate);
    }
    const hasCheaperPreD1Window = Number.isFinite(minPreD1BuyRate)
        && Number.isFinite(maxPreD1BuyRate)
        && minPreD1BuyRate < maxPreD1BuyRate - 0.005;

    for (let coverIndex = d1Index; coverIndex < demands.length; coverIndex += 1) {
        let runningBattery = currentBatteryKwh;
        let minNeededThroughCover = 0;
        for (let i = 0; i <= coverIndex; i += 1) {
            runningBattery -= demands[i].totalBatteryKwh;
            if (runningBattery < floorKwh) {
                minNeededThroughCover = Math.max(minNeededThroughCover, floorKwh - runningBattery);
            }
        }
        if (Math.abs(minNeededThroughCover - prevMinNeeded) <= 1e-6) continue;
        prevMinNeeded = minNeededThroughCover;

        const small1BatteryKwh = Math.min(
            maxAddToFullBeforeD1,
            bigAddBatteryKwh,
            minNeededThroughCover + settings.capacityKwh * URGENT_CHARGE_MARGIN_FRACTION,
        );
        if (small1BatteryKwh <= 0 || bigAddBatteryKwh - small1BatteryKwh < MIN_SPLIT_REMAINING_BATTERY_KWH) {
            break;
        }

        const small1WallKwh = small1BatteryKwh / driving.chargingEfficiency;
        const small1HeadroomCeiling = Math.min(
            settings.capacityKwh,
            Math.max(targetKwh, Math.max(0, batteryBeforeD1) + small1BatteryKwh),
        );
        const small1EarliestSec = earliestStartWithHeadroomSec(
            demands,
            nowSec,
            currentBatteryKwh,
            small1BatteryKwh,
            small1HeadroomCeiling,
        );
        const small1Window = findBestWindow({
            earliestStartSec: small1EarliestSec,
            deadlineSec: d1DeadlineSec,
            wallKwh: small1WallKwh,
            powerKw,
            timeline,
            initialBanks,
            ratesByKey,
            billingCycleEndSec: params.billingCycleEndSec,
            awayIntervals,
        });
        if (!small1Window) continue;

        const d2SmallIndex = findFirstDeadline(demands, 0, currentBatteryKwh + small1BatteryKwh, floorKwh);
        if (d2SmallIndex !== null && d2SmallIndex <= d1Index) continue;

        const small2DeadlineSec = d2SmallIndex !== null
            ? demands[d2SmallIndex].firstDepartureSec
            : horizonEndSec;
        const coverTripEndSec = demands[coverIndex].tripCount > 0 && demands[coverIndex].consumptionEvents.length > 0
            ? Math.max(...demands[coverIndex].consumptionEvents.map(ev => ev.atSec))
            : 0;
        const small2BaseEarliestSec = Math.max(nowSec, small1Window.best.endSec, coverTripEndSec);
        if (small2BaseEarliestSec >= small2DeadlineSec) continue;

        const batteryAfterCover = (currentBatteryKwh + small1BatteryKwh)
            - demands.slice(0, coverIndex + 1).reduce((s, d) => s + d.totalBatteryKwh, 0);
        const batteryAtD2Small = d2SmallIndex !== null
            ? (currentBatteryKwh + small1BatteryKwh)
                - demands.slice(0, d2SmallIndex).reduce((s, d) => s + d.totalBatteryKwh, 0)
            : null;
        const minNeededForD2Small = d2SmallIndex !== null && batteryAtD2Small !== null
            ? Math.max(0, floorKwh - (batteryAtD2Small - demands[d2SmallIndex].totalBatteryKwh))
            : 0;
        const maxAddForD2Small = d2SmallIndex !== null && batteryAtD2Small !== null
            ? Math.max(0, settings.capacityKwh - Math.max(0, batteryAtD2Small))
            : Math.max(0, settings.capacityKwh - Math.max(0, batteryAfterCover));
        if (minNeededForD2Small > maxAddForD2Small + 1e-6) continue;

        let small2BatteryKwh = Math.min(
            maxAddForD2Small,
            Math.max(minNeededForD2Small, Math.max(0, targetKwh - Math.max(0, batteryAfterCover))),
        );
        if (small2BatteryKwh <= 0.1) continue;
        let small2WallKwh = small2BatteryKwh / driving.chargingEfficiency;

        const small2HeadroomCeiling = Math.min(
            settings.capacityKwh,
            Math.max(targetKwh, Math.max(0, batteryAtD2Small ?? batteryAfterCover) + small2BatteryKwh),
        );
        let small2EarliestSec = earliestStartWithHeadroomSec(
            demands,
            small2BaseEarliestSec,
            currentBatteryKwh + small1BatteryKwh,
            small2BatteryKwh,
            small2HeadroomCeiling,
        );
        let maxFeasibleWallForSmall2 = maxWallForHomeDuration(
            maxContiguousHomeDurationSec(small2EarliestSec, small2DeadlineSec, awayIntervals),
        );
        const minNeededWallForD2Small = minNeededForD2Small / driving.chargingEfficiency;
        if (small2WallKwh > maxFeasibleWallForSmall2) {
            if (maxFeasibleWallForSmall2 < minNeededWallForD2Small - 1e-6) {
                const minHeadroomCeilingSmall2 = Math.min(
                    settings.capacityKwh,
                    Math.max(targetKwh, Math.max(0, batteryAtD2Small ?? batteryAfterCover) + minNeededForD2Small),
                );
                const minEarliestSmall2 = earliestStartWithHeadroomSec(
                    demands,
                    small2BaseEarliestSec,
                    currentBatteryKwh + small1BatteryKwh,
                    minNeededForD2Small,
                    minHeadroomCeilingSmall2,
                );
                if (minEarliestSmall2 < small2EarliestSec) {
                    const retryMaxWallSmall2 = maxWallForHomeDuration(
                        maxContiguousHomeDurationSec(minEarliestSmall2, small2DeadlineSec, awayIntervals),
                    );
                    if (retryMaxWallSmall2 >= minNeededWallForD2Small - 1e-6) {
                        const headroomAtRetrySmall2 = Math.max(
                            minNeededForD2Small,
                            minHeadroomCeilingSmall2
                                - batteryAtTime(demands, currentBatteryKwh + small1BatteryKwh, minEarliestSmall2),
                        );
                        small2EarliestSec = minEarliestSmall2;
                        maxFeasibleWallForSmall2 = Math.min(
                            retryMaxWallSmall2,
                            headroomAtRetrySmall2 / driving.chargingEfficiency,
                        );
                    }
                }
            }
            if (maxFeasibleWallForSmall2 >= minNeededWallForD2Small - 1e-6 && maxFeasibleWallForSmall2 > 0.1) {
                small2WallKwh = maxFeasibleWallForSmall2;
                small2BatteryKwh = small2WallKwh * driving.chargingEfficiency;
            } else {
                continue;
            }
        }

        let small2Window = findBestWindow({
            earliestStartSec: small2EarliestSec,
            deadlineSec: small2DeadlineSec,
            wallKwh: small2WallKwh,
            powerKw,
            timeline,
            initialBanks: small1Window.best.remainingBanks,
            ratesByKey,
            billingCycleEndSec: params.billingCycleEndSec,
            awayIntervals,
        });
        if (!small2Window) continue;

        // Account for driving that completes after `coverIndex` but before Charge 2 starts so
        // Charge 2 still reaches the target when its cheapest window is later (e.g. Sunday).
        const batteryAtSmall2Start = batteryAtTime(
            demands,
            currentBatteryKwh + small1BatteryKwh,
            small2Window.best.startSec,
        );
        if (batteryAtSmall2Start < batteryAfterCover - 0.1) {
            const desiredSmall2AtStart = Math.min(
                settings.capacityKwh - batteryAtSmall2Start,
                Math.max(minNeededForD2Small, targetKwh - batteryAtSmall2Start),
            );
            const desiredSmall2WallAtStart = desiredSmall2AtStart / driving.chargingEfficiency;
            if (desiredSmall2WallAtStart > small2WallKwh + 0.1) {
                const maxFeasibleAtStart = maxWallForHomeDuration(
                    maxContiguousHomeDurationSec(small2Window.best.startSec, small2DeadlineSec, awayIntervals),
                );
                const resizedWall = Math.min(desiredSmall2WallAtStart, maxFeasibleAtStart);
                if (resizedWall > small2WallKwh + 0.1) {
                    const resizedWindow = findBestWindow({
                        earliestStartSec: small2Window.best.startSec,
                        deadlineSec: small2DeadlineSec,
                        wallKwh: resizedWall,
                        powerKw,
                        timeline,
                        initialBanks: small1Window.best.remainingBanks,
                        ratesByKey,
                        billingCycleEndSec: params.billingCycleEndSec,
                        awayIntervals,
                    });
                    if (resizedWindow) {
                        small2Window = resizedWindow;
                        small2WallKwh = resizedWall;
                        small2BatteryKwh = resizedWall * driving.chargingEfficiency;
                    }
                }
            }
        }

        // Compare for the same total energy: when Charge 2 adds more energy than `deltaWallKwh`
        // (e.g. replenishing the D1 trip to reach target), price that non-deferred extra energy in
        // Charge 2's window against `bigWindow.best.remainingBanks` so both plans deliver the same
        // total kWh and account for export-cushion depletion.
        const deltaWallKwh = bigWallKwh - small1WallKwh;
        const marginalBigCost = bigWindow.best.cost - small1Window.best.cost;
        let splitSavings = 0;
        if (deltaWallKwh > 1e-6) {
            if (small2WallKwh <= deltaWallKwh + 1e-6) {
                const comparableBigCost = marginalBigCost * (small2WallKwh / deltaWallKwh);
                splitSavings = comparableBigCost - small2Window.best.cost;
            } else {
                const extraWallKwh = small2WallKwh - deltaWallKwh;
                const extraDurationSec = Math.max(300, Math.round((extraWallKwh / powerKw) * 3600));
                const extraAtStart = scoreWindow({
                    startSec: small2Window.best.startSec,
                    wallKwh: extraWallKwh,
                    durationSec: extraDurationSec,
                    timeline,
                    initialBanks: bigWindow.best.remainingBanks,
                    ratesByKey,
                    billingCycleEndSec: params.billingCycleEndSec,
                });
                const extraAtEnd = scoreWindow({
                    startSec: Math.max(small2Window.best.startSec, small2Window.best.endSec - extraDurationSec),
                    wallKwh: extraWallKwh,
                    durationSec: extraDurationSec,
                    timeline,
                    initialBanks: bigWindow.best.remainingBanks,
                    ratesByKey,
                    billingCycleEndSec: params.billingCycleEndSec,
                });
                const extraCandidates = [extraAtStart, extraAtEnd].filter((w): w is ScoredWindow => w !== null);
                const extraCost = extraCandidates.length > 0
                    ? Math.min(...extraCandidates.map(w => w.cost))
                    : small2Window.best.cost * (extraWallKwh / small2WallKwh);
                splitSavings = (bigWindow.best.cost + extraCost) - (small1Window.best.cost + small2Window.best.cost);
            }
        }

        const candidate: SplitCandidate = {
            small1BatteryKwh,
            small1WallKwh,
            small1Window,
            small2BatteryKwh,
            small2WallKwh,
            small2Window,
            small2DeadlineSec,
            d2SmallIndex,
            batteryAtD2Small,
            splitSavings,
        };
        if (d2SmallIndex !== null && !avoidedMidWeekCandidate) {
            avoidedMidWeekCandidate = candidate;
        }
        const marginalBigRate = deltaWallKwh > 1e-6 ? marginalBigCost / deltaWallKwh : 0;
        const bigFitsInCheapestPreD1Rate = hasCheaperPreD1Window && marginalBigRate <= minPreD1BuyRate + 0.005;
        if (!bigFitsInCheapestPreD1Rate && (!bestSplit || candidate.splitSavings > bestSplit.splitSavings + 0.005)) {
            bestSplit = candidate;
        }
    }

    if (bestSplit && bestSplit.splitSavings >= MIN_SPLIT_SAVINGS) {
        const batteryAtSmall1Start = batteryAtTime(demands, currentBatteryKwh, bestSplit.small1Window.best.startSec);
        const fromSoc1Small = Math.max(0, (batteryAtSmall1Start / settings.capacityKwh) * 100);
        const toSoc1Small = Math.min(100, fromSoc1Small + (bestSplit.small1BatteryKwh / settings.capacityKwh) * 100);
        const batteryAtSmall2Start = batteryAtTime(
            demands,
            currentBatteryKwh + bestSplit.small1BatteryKwh,
            bestSplit.small2Window.best.startSec,
        );
        const fromSoc2 = Math.max(0, (batteryAtSmall2Start / settings.capacityKwh) * 100);
        const toSoc2 = Math.min(100, fromSoc2 + (bestSplit.small2BatteryKwh / settings.capacityKwh) * 100);
        const charge1CoveredThrough = bestSplit.d2SmallIndex !== null
            ? demands[Math.max(0, bestSplit.d2SmallIndex - 1)].date
            : coveredThroughDateFrom(demands, 0, currentBatteryKwh + bestSplit.small1BatteryKwh, floorKwh);
        const charge2CoveredThrough = bestSplit.d2SmallIndex !== null && bestSplit.batteryAtD2Small !== null
            ? coveredThroughDateFrom(
                demands,
                bestSplit.d2SmallIndex,
                bestSplit.batteryAtD2Small + bestSplit.small2BatteryKwh,
                floorKwh,
            )
            : coveredThroughDateFrom(
                demands,
                0,
                currentBatteryKwh + bestSplit.small1BatteryKwh + bestSplit.small2BatteryKwh,
                floorKwh,
            );
        commitBanks(bestSplit.small2Window.best.remainingBanks);
        return {
            ...basePlan,
            status: 'planned',
            mode: 'two_charges',
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays,
            dailyTotals,
            charge1: buildChargeSessionDTO({
                result: bestSplit.small1Window,
                deadlineSec: d1DeadlineSec,
                wallKwh: bestSplit.small1WallKwh,
                fromSocPct: fromSoc1Small,
                toSocPct: toSoc1Small,
                coveredThroughDate: charge1CoveredThrough,
            }),
            charge2: buildChargeSessionDTO({
                result: bestSplit.small2Window,
                deadlineSec: bestSplit.small2DeadlineSec,
                wallKwh: bestSplit.small2WallKwh,
                fromSocPct: fromSoc2,
                toSocPct: toSoc2,
                coveredThroughDate: charge2CoveredThrough,
            }),
        };
    }

    // 3. Check if even after charging to targetStateOfCharge, a second charge D2 is needed within 10 days.
    const d2BigIndex = findFirstDeadline(demands, 0, currentBatteryKwh + bigAddBatteryKwh, floorKwh);
    if (d2BigIndex !== null && d2BigIndex > d1Index) {
        const d2DeadlineSec = demands[d2BigIndex].firstDepartureSec;
        const batteryAtD2BeforeCharge = (currentBatteryKwh + bigAddBatteryKwh)
            - demands.slice(0, d2BigIndex).reduce((s, d) => s + d.totalBatteryKwh, 0);
        const minNeededForD2 = Math.max(0, floorKwh - (batteryAtD2BeforeCharge - demands[d2BigIndex].totalBatteryKwh));
        const maxAddForD2 = Math.max(0, settings.capacityKwh - Math.max(0, batteryAtD2BeforeCharge));
        const charge2FeasibleByCapacity = minNeededForD2 <= maxAddForD2 + 1e-6;
        let charge2BatteryKwh = Math.min(
            maxAddForD2,
            Math.max(minNeededForD2, Math.max(0, targetKwh - Math.max(0, batteryAtD2BeforeCharge))),
        );
        let charge2WallKwh = charge2BatteryKwh / driving.chargingEfficiency;

        const charge2HeadroomCeiling = Math.min(
            settings.capacityKwh,
            Math.max(targetKwh, batteryAtD2BeforeCharge + charge2BatteryKwh),
        );
        const charge2BaseEarliestSec = Math.max(nowSec, bigWindow.best.endSec);
        let charge2EarliestSec = earliestStartWithHeadroomSec(
            demands,
            charge2BaseEarliestSec,
            currentBatteryKwh + bigAddBatteryKwh,
            charge2BatteryKwh,
            charge2HeadroomCeiling,
        );
        let maxFeasibleWallForD2 = maxWallForHomeDuration(
            maxContiguousHomeDurationSec(charge2EarliestSec, d2DeadlineSec, awayIntervals),
        );
        const minNeededWallForD2 = minNeededForD2 / driving.chargingEfficiency;
        if (charge2WallKwh > maxFeasibleWallForD2) {
            if (maxFeasibleWallForD2 < minNeededWallForD2 - 1e-6) {
                const minHeadroomCeiling2 = Math.min(
                    settings.capacityKwh,
                    Math.max(targetKwh, batteryAtD2BeforeCharge + minNeededForD2),
                );
                const minEarliestSec2 = earliestStartWithHeadroomSec(
                    demands,
                    charge2BaseEarliestSec,
                    currentBatteryKwh + bigAddBatteryKwh,
                    minNeededForD2,
                    minHeadroomCeiling2,
                );
                if (minEarliestSec2 < charge2EarliestSec) {
                    const retryMaxWall2 = maxWallForHomeDuration(
                        maxContiguousHomeDurationSec(minEarliestSec2, d2DeadlineSec, awayIntervals),
                    );
                    if (retryMaxWall2 >= minNeededWallForD2 - 1e-6) {
                        const headroomAtRetry2 = Math.max(
                            minNeededForD2,
                            minHeadroomCeiling2 - batteryAtTime(demands, currentBatteryKwh + bigAddBatteryKwh, minEarliestSec2),
                        );
                        charge2EarliestSec = minEarliestSec2;
                        maxFeasibleWallForD2 = Math.min(
                            retryMaxWall2,
                            headroomAtRetry2 / driving.chargingEfficiency,
                        );
                    }
                }
            }
            if (maxFeasibleWallForD2 >= minNeededWallForD2 - 1e-6 && maxFeasibleWallForD2 > 0.1) {
                charge2WallKwh = maxFeasibleWallForD2;
                charge2BatteryKwh = charge2WallKwh * driving.chargingEfficiency;
            }
        }
        const secondWindow = charge2FeasibleByCapacity
            ? findBestWindow({
                earliestStartSec: charge2EarliestSec,
                deadlineSec: d2DeadlineSec,
                wallKwh: charge2WallKwh,
                powerKw,
                timeline,
                initialBanks: bigWindow.best.remainingBanks,
                ratesByKey,
                billingCycleEndSec: params.billingCycleEndSec,
                awayIntervals,
            })
            : null;
        const batteryAtCharge2Start = secondWindow
            ? batteryAtTime(demands, currentBatteryKwh + bigAddBatteryKwh, secondWindow.best.startSec)
            : batteryAtD2BeforeCharge;
        const fromSoc2 = Math.max(0, (batteryAtCharge2Start / settings.capacityKwh) * 100);
        const toSoc2 = Math.min(100, fromSoc2 + (charge2BatteryKwh / settings.capacityKwh) * 100);

        commitBanks(secondWindow ? secondWindow.best.remainingBanks : bigWindow.best.remainingBanks);
        return {
            ...basePlan,
            status: 'planned',
            mode: 'two_charges',
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays,
            dailyTotals,
            charge1: buildChargeSessionDTO({
                result: bigWindow,
                deadlineSec: d1DeadlineSec,
                wallKwh: bigWallKwh,
                fromSocPct: bigFromSocPct,
                toSocPct: bigToSocPct,
                coveredThroughDate: demands[Math.max(0, d2BigIndex - 1)].date,
            }),
            charge2: secondWindow
                ? buildChargeSessionDTO({
                    result: secondWindow,
                    deadlineSec: d2DeadlineSec,
                    wallKwh: charge2WallKwh,
                    fromSocPct: fromSoc2,
                    toSocPct: toSoc2,
                    coveredThroughDate: coveredThroughDateFrom(
                        demands,
                        d2BigIndex,
                        batteryAtD2BeforeCharge + charge2BatteryKwh,
                        floorKwh,
                    ),
                })
                : null,
        };
    }

    // 4. One charge to target covers all 10 days cleanly (and beat any 2-charge split).
    const coveredDate = coveredThroughDateFrom(demands, 0, currentBatteryKwh + bigAddBatteryKwh, floorKwh);
    let avoidedNote: string | null = null;
    if (avoidedMidWeekCandidate) {
        const startDay = formatShortDay(
            Temporal.Instant.fromEpochMilliseconds(bigWindow.best.startSec * 1000)
                .toZonedDateTimeISO(params.timeZone)
                .toPlainDate()
                .toString(),
            params.timeZone,
        );
        const coveredDay = formatShortDay(coveredDate, params.timeZone);
        avoidedNote = `Charging to ${Math.round(bigToSocPct)}% ${startDay} covers through ${coveredDay}, avoiding a mid-week charge at ${formatClock(avoidedMidWeekCandidate.small2Window.best.startSec, params.timeZone)}.`;
    }
    commitBanks(bigWindow.best.remainingBanks);
    return {
        ...basePlan,
        status: 'planned',
        mode: 'single_big_charge',
        avoidedChargeNote: avoidedNote,
        total10DayWallKwh,
        coveredDays,
        dailyTotals,
        charge1: buildChargeSessionDTO({
            result: bigWindow,
            deadlineSec: d1DeadlineSec,
            wallKwh: bigWallKwh,
            fromSocPct: bigFromSocPct,
            toSocPct: bigToSocPct,
            coveredThroughDate: coveredDate,
        }),
        charge2: null,
    };
}
