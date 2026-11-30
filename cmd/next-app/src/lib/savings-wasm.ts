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

interface SavingsWasmResult {
    cycle: SavingsFigures;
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

export function makeSavingsWasmInput(
    days: EnergyHistoryDay[],
    timeline: SiteTariffsTimelineResponse,
    billingDay: number,
    now: Date,
    measuredAgingPercentPerYear?: number,
) {
    return {
        days: days.map(day => ({
            day: formatSiteDate(day.dayStart, timeline.timezone),
            dayStart: +day.dayStart / 1000,
            ...flowSlots(day),
        })),
        timeline,
        billingDay,
        now: +now / 1000,
        measuredAgingPercentPerYear,
    };
}

export function evaluateSavingsWasm(input: ReturnType<typeof makeSavingsWasmInput>) {
    return callPWUsageCoreJson<typeof input, SavingsWasmResult>('savings_evaluate', input);
}
