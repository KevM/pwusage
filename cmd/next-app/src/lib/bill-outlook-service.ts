import type { BillOutlookPoint } from './bill-outlook-history';
import { evaluateBillOutlookWasm, type BillOutlookShiftDTO } from './bill-outlook-wasm';
import { loadHouseholdPatternForSite, toPlanningContextDTO } from './household-pattern-service';
import type { MobileBillPeriod, MobileBillSummary } from './mobile-dashboard-contract';
import type { SolarForecastIntervalDTO } from './solar-forecast-wasm';

export interface SolarForecastAttribution {
    label: string;
    url: string;
}

export interface BillOutlookSolarForecastInput {
    intervals: SolarForecastIntervalDTO[];
    attribution?: SolarForecastAttribution;
}

export interface BillOutlookViewModel {
    siteId: string;
    siteName: string;
    timeZone: string;
    currency: string;
    cycleStart: string;
    cycleEnd: string;
    now: string;
    observedThrough: string | null;
    estimatedCostSoFar: number | null;
    periodsSoFar: MobileBillPeriod[];
    recordedPoints: BillOutlookPoint[];
    projectedPoints: BillOutlookPoint[];
    usesSolar: boolean;
    usesHistory: boolean;
    bestShift: BillOutlookShiftDTO | null;
    isCompleteHistory: boolean;
    isIncompleteAttribution: boolean;
    solarAttribution: SolarForecastAttribution | null;
}

export interface LoadBillOutlookInput {
    site: { id: string; name: string; timezone: string };
    summary: MobileBillSummary;
    solarForecast?: BillOutlookSolarForecastInput | null;
    now?: Date;
}

/**
 * Orchestrate current-cycle Bill Outlook for SSR:
 * loads `HouseholdPattern`, checks pre-guards, invokes `evaluateBillOutlookWasm`,
 * and returns a JSON-serializable `BillOutlookViewModel`.
 */
export async function loadBillOutlookViewModel({
    site,
    summary,
    solarForecast = null,
    now = new Date(),
}: LoadBillOutlookInput): Promise<BillOutlookViewModel> {
    const { currentBill, outlook } = summary;
    const isIncompleteAttribution = currentBill.status === 'incomplete-attribution';
    const recordedPoints = outlook ? outlook.points.filter((point) => point.complete) : [];
    const isCompleteHistory = Boolean(outlook && outlook.complete);

    const baseModel: BillOutlookViewModel = {
        siteId: site.id,
        siteName: site.name,
        timeZone: site.timezone,
        currency: currentBill.currency,
        cycleStart: currentBill.cycleStart,
        cycleEnd: currentBill.cycleEnd,
        now: now.toISOString(),
        observedThrough: outlook?.observedThrough ?? null,
        estimatedCostSoFar: currentBill.estimatedCost,
        periodsSoFar: currentBill.periods,
        recordedPoints,
        projectedPoints: [],
        usesSolar: false,
        usesHistory: false,
        bestShift: null,
        isCompleteHistory,
        isIncompleteAttribution,
        solarAttribution: null,
    };

    if (
        isIncompleteAttribution ||
        !outlook ||
        !outlook.complete ||
        outlook.points.length === 0 ||
        outlook.tariffTimeline.length === 0
    ) {
        return baseModel;
    }

    const { pattern, computedAt } = await loadHouseholdPatternForSite(site, now);
    const computedAtMs = Date.parse(computedAt);
    const computedAtSec = Number.isFinite(computedAtMs)
        ? Math.floor(computedAtMs / 1000)
        : Math.floor(now.getTime() / 1000);
    const planningContext = toPlanningContextDTO(pattern, site.timezone, computedAtSec);

    if (!planningContext) {
        return baseModel;
    }

    const cycleEndMs = Date.parse(currentBill.cycleEnd);
    const nowSec = Math.floor(now.getTime() / 1000);
    const cycleEndSec = Number.isFinite(cycleEndMs) ? Math.floor(cycleEndMs / 1000) : nowSec;

    try {
        const evaluated = await evaluateBillOutlookWasm({
            history: outlook,
            context: planningContext,
            forecast: solarForecast?.intervals ?? [],
            nowSec,
            cycleEndSec,
        });

        return {
            ...baseModel,
            projectedPoints: evaluated.points,
            usesSolar: evaluated.usesSolar,
            usesHistory: evaluated.usesHistory,
            bestShift: evaluated.bestShift,
            solarAttribution: evaluated.usesSolar ? (solarForecast?.attribution ?? null) : null,
        };
    } catch (error) {
        console.warn('[bill-outlook-service] evaluateBillOutlookWasm failed:', error);
        return baseModel;
    }
}
