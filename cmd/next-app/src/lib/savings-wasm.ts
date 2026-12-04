import { formatSiteDate } from './date-utils';
import { flowSlots } from './energy-flow-slots';
import type { EnergyHistoryDay } from './prototypes/compact-history-store';
import { callPWUsageCoreJson } from './pwusage-core-wasm';
import type { SiteTariffsTimelineResponse } from './tariff-contract';

interface SavingsFigures {
    costs: {
        recorded: number;
        batteryFixed: number;
        solarAlone: number;
        noSolar: number;
        solarAloneActual: number;
        noSolarActual: number;
    };
    daysWithData: number;
    daysInPeriod: number;
    estimatedDays: number;
    coverageGaps: {
        cause: 'noFixedRatePlan' | 'noRatePlan' | 'noData';
        days: number;
        ranges: { first: string; last: string }[];
        fixedRatePlanStart?: string;
    }[];
}

type BreakEven =
    | { paidOff: { month: number } }
    | { projected: { month: number } }
    | { notWithinHorizon: Record<string, never> }
    | { needsFullYear: { countedDays: number } }
    | { noCost: Record<string, never> };

interface ComponentPayback {
    component: 'solar' | 'powerwall';
    netCost: number;
    paidToDate: number;
    since: string;
    breakEven: BreakEven;
}

export interface SavingsWasmResult {
    cycle: SavingsFigures;
    cycleStart?: number;
    cycleEnd?: number;
    year: SavingsFigures;
    lifetime: SavingsFigures;
    firstStoredDay?: number;
    batteryStartDay?: string;
    payback?: {
        components: ComponentPayback[];
        combined?: ComponentPayback;
        assumptions: {
            rateGrowth: { annualRate: number; isMeasured: boolean; measuredSince?: string };
            solarDecline: number;
            solarDeclineMeasured: boolean;
            batteryFadePerYear?: number;
        };
        coverage: SavingsFigures;
        unrecordedBeforeDay?: string;
    };
}

/** One stored day as the Wasm core reads it (`EnergyFlowDay`): the `/days` flow slots and the day start in seconds. */
export interface FlowDayInput {
    day: string;
    dayStart: number;
    solarWh: (number | null)[];
    loadWh: (number | null)[];
    gridWh: (number | null)[];
    batteryWh: (number | null)[];
    batterySoc: (number | null)[];
}

export function flowDayInput(day: EnergyHistoryDay, timeZone: string): FlowDayInput {
    return { day: formatSiteDate(day.dayStart, timeZone), dayStart: +day.dayStart / 1000, ...flowSlots(day) };
}

export function makeSavingsWasmInput(
    days: EnergyHistoryDay[],
    timeline: SiteTariffsTimelineResponse,
    billingDay: number,
    now: Date,
    measuredAgingPercentPerYear?: number,
) {
    return {
        days: days.map(day => flowDayInput(day, timeline.timezone)),
        timeline,
        billingDay,
        now: +now / 1000,
        measuredAgingPercentPerYear,
    };
}

export function evaluateSavingsWasm(input: ReturnType<typeof makeSavingsWasmInput>) {
    return callPWUsageCoreJson<typeof input, SavingsWasmResult>('savings_evaluate', input);
}

/** A billing cycle in epoch seconds, `[start, end)`. */
export interface SavingsCycle {
    start: number;
    end: number;
}

/** The fixed-rate battery scenario's state between cycles; compared exactly. */
export interface SavingsBatteryCarry {
    startDay?: string | null;
    stateWh?: number | null;
}

/** One priced cycle as the core encodes it. Opaque here: cached and handed back to `savings_finish`. */
export interface SavingsCycleResult {
    start: number;
    end: number;
    costs: Record<string, number>;
    daysWithData: number;
    estimatedDays: number;
    dayStatusRuns: { first: string; last: string; status: string }[];
}

export interface SavingsPricedCycle {
    result: SavingsCycleResult;
    carry: SavingsBatteryCarry;
}

export const INITIAL_BATTERY_CARRY: SavingsBatteryCarry = {};

export function savingsCyclesWasm(input: {
    timeline: SiteTariffsTimelineResponse; billingDay: number; now: number; firstDayStart: number;
}) {
    return callPWUsageCoreJson<typeof input, { cycles: SavingsCycle[] }>('savings_cycles', input);
}

export function priceSavingsRunWasm(input: {
    days: FlowDayInput[]; cycles: SavingsCycle[]; carry: SavingsBatteryCarry; timeline: SiteTariffsTimelineResponse; now: number;
}) {
    return callPWUsageCoreJson<typeof input, { cycles: SavingsPricedCycle[] }>('savings_price_run', input);
}

export function finishSavingsWasm(input: {
    cycles: SavingsCycleResult[]; firstStoredDay: number; batteryStartDay: string | null;
    timeline: SiteTariffsTimelineResponse; billingDay: number; now: number; measuredAgingPercentPerYear?: number;
}) {
    return callPWUsageCoreJson<typeof input, SavingsWasmResult>('savings_finish', input);
}
