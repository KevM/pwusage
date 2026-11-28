import type { BillOutlookPoint } from './bill-outlook-history';
import type { MobileBillOutlook } from './mobile-dashboard-contract';
import { buildSiteTimeZone, callPWUsageCoreJson } from './pwusage-core-wasm';
import type { SmartShiftPlanningContextDTO } from './smart-shift-wasm';
import type { SolarForecastIntervalDTO } from './solar-forecast-wasm';

export interface BillOutlookBucketDTO {
    tariffName: string;
    periodName: string;
    netGridKwh: number;
    buyRate: number;
    sellRate: number;
}

export interface BillOutlookPeriodDTO {
    tariffName: string;
    periodName: string;
    netGridKwh: number;
}

export interface BillOutlookPointWasmDTO {
    /** UTC epoch seconds. */
    date: number;
    buckets: BillOutlookBucketDTO[];
    complete: boolean;
    estimatedCost: number;
    periods: BillOutlookPeriodDTO[];
}

export interface BillOutlookTariffWasmDTO {
    /** UTC epoch seconds. */
    start: number;
    /** UTC epoch seconds. */
    end: number;
    periodKey: string;
    name: string;
    buyRate: number;
    sellRate: number;
    tariffName: string;
    periodName: string;
}

export interface BillOutlookTariffDTO {
    start: string;
    end: string;
    periodKey: string;
    name: string;
    buyRate: number;
    sellRate: number;
    tariffName: string;
    periodName: string;
}

export interface BillOutlookShiftDTO {
    cushion: BillOutlookTariffDTO;
    gap: BillOutlookTariffDTO;
    energyKwh: number;
    savings: number;
}

export interface BillOutlookEvaluateInput {
    history: MobileBillOutlook;
    context: SmartShiftPlanningContextDTO;
    forecast?: SolarForecastIntervalDTO[] | null;
    /** UTC epoch seconds. */
    nowSec: number;
    /** UTC epoch seconds. */
    cycleEndSec: number;
}

export interface BillOutlookEvaluateResult {
    points: BillOutlookPoint[];
    usesSolar: boolean;
    usesHistory: boolean;
    bestShift: BillOutlookShiftDTO | null;
}

interface BillOutlookShiftWasmDTO {
    cushion: BillOutlookTariffWasmDTO;
    gap: BillOutlookTariffWasmDTO;
    energyKwh: number;
    savings: number;
}

interface BillOutlookEvaluateWasmResponse {
    points: BillOutlookPointWasmDTO[];
    usesSolar: boolean;
    usesHistory: boolean;
    bestShift?: BillOutlookShiftWasmDTO | null;
}

function isoToEpochSec(iso: string, fieldName: string): number {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) {
        throw new Error(`Invalid ISO timestamp for ${fieldName}: ${iso}`);
    }
    return ms / 1000;
}

function epochSecToIso(epochSec: number): string {
    return new Date(epochSec * 1000).toISOString();
}

function toTariffDTO(segment: BillOutlookTariffWasmDTO): BillOutlookTariffDTO {
    return {
        start: epochSecToIso(segment.start),
        end: epochSecToIso(segment.end),
        periodKey: segment.periodKey,
        name: segment.name,
        buyRate: segment.buyRate,
        sellRate: segment.sellRate,
        tariffName: segment.tariffName,
        periodName: segment.periodName,
    };
}

export async function evaluateBillOutlookWasm(
    input: BillOutlookEvaluateInput,
): Promise<BillOutlookEvaluateResult> {
    const observedThroughSec = isoToEpochSec(input.history.observedThrough, 'history.observedThrough');
    const cycleStartSec = input.history.points.length > 0
        ? isoToEpochSec(input.history.points[0].date, 'history.points[0].date')
        : observedThroughSec;
    const siteTimeZone = buildSiteTimeZone(
        input.context.timeZone,
        Math.min(cycleStartSec, observedThroughSec, input.nowSec),
        Math.max(input.nowSec, input.cycleEndSec),
    );

    const wasmHistory = {
        points: input.history.points.map((point, index): BillOutlookPointWasmDTO => ({
            date: isoToEpochSec(point.date, `history.points[${index}].date`),
            buckets: point.buckets,
            complete: point.complete,
            estimatedCost: point.estimatedCost,
            periods: point.periods,
        })),
        observedThrough: observedThroughSec,
        complete: input.history.complete,
        tariffTimeline: input.history.tariffTimeline.map((segment, index): BillOutlookTariffWasmDTO => ({
            start: isoToEpochSec(segment.start, `history.tariffTimeline[${index}].start`),
            end: isoToEpochSec(segment.end, `history.tariffTimeline[${index}].end`),
            periodKey: segment.periodKey,
            name: segment.name,
            buyRate: segment.buyRate,
            sellRate: segment.sellRate,
            tariffName: segment.tariffName,
            periodName: segment.periodName,
        })),
    };

    const response = await callPWUsageCoreJson<unknown, BillOutlookEvaluateWasmResponse>(
        'bill_outlook_evaluate',
        {
            history: wasmHistory,
            context: input.context,
            forecast: input.forecast ?? null,
            now: input.nowSec,
            cycleEnd: input.cycleEndSec,
            siteTimeZone,
        },
    );

    return {
        points: response.points.map((point): BillOutlookPoint => ({
            date: epochSecToIso(point.date),
            buckets: point.buckets,
            complete: point.complete,
            estimatedCost: point.estimatedCost,
            periods: point.periods,
        })),
        usesSolar: response.usesSolar,
        usesHistory: response.usesHistory,
        bestShift: response.bestShift
            ? {
                cushion: toTariffDTO(response.bestShift.cushion),
                gap: toTariffDTO(response.bestShift.gap),
                energyKwh: response.bestShift.energyKwh,
                savings: response.bestShift.savings,
            }
            : null,
    };
}
