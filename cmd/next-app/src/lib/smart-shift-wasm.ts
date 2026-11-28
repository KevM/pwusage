import { buildSiteTimeZone, callPWUsageCoreJson } from './pwusage-core-wasm';
import type { SolarForecastIntervalDTO } from './solar-forecast-wasm';

export interface SmartShiftTariffSegmentDTO {
    /** UTC epoch seconds. */
    start: number;
    /** UTC epoch seconds. */
    end: number;
    periodKey: string;
    name: string;
    buyRate: number;
    sellRate: number;
}

export interface SmartShiftPeriodDTO {
    name: string;
    marginalCost?: number | null;
    basis: string;
    cycleNetExportKwh: number;
    isActive: boolean;
    nextStartPhrase?: string | null;
    buyRate: number;
    sellRate: number;
}

export interface SmartShiftLoadTimingDTO {
    hasTariff: boolean;
    hasCycleData: boolean;
    activeIsCheapest: boolean;
    periods: SmartShiftPeriodDTO[];
    pricingPeriods: SmartShiftPeriodDTO[];
    tariffTimeline: SmartShiftTariffSegmentDTO[];
    nextCheaper?: { name: string; marginalCost: number; phrase: string } | null;
    nextCheaperPhrase?: string | null;
    nextStartPhraseByKey: Record<string, string>;
}

export interface SmartShiftPlanningSlotDTO {
    localMinute: number;
    homeKw?: number | null;
    batteryNetChargeKw?: number | null;
    gridNetExportKw?: number | null;
    cautiousGridNetExportKw?: number | null;
}

export interface SmartShiftPlanningContextDTO {
    timeZone: string;
    slots: SmartShiftPlanningSlotDTO[];
    /** UTC epoch seconds. */
    asOf: number;
}

export interface SmartShiftCarSettingsDTO {
    capacityKwh: number;
    initialStateOfCharge: number;
    targetStateOfCharge: number;
    chargingLevel: 'level1' | 'level2';
}

export interface SmartShiftLoadProfileDTO {
    id: string;
    name: string;
    kind: 'car' | 'appliance' | 'custom';
    energyKwh: number;
    durationHours: number;
    carSettings?: SmartShiftCarSettingsDTO | null;
    size?: 'small' | 'medium' | 'large' | null;
    actionVerb?: string | null;
    symbol?: string | null;
}

export interface SmartShiftEvaluateInput {
    /** UTC epoch seconds. */
    nowSec: number;
    timing: SmartShiftLoadTimingDTO;
    forecastAvailable: boolean;
    intervals?: SolarForecastIntervalDTO[] | null;
    context?: SmartShiftPlanningContextDTO | null;
    /** UTC epoch seconds. */
    balanceSourceTimeSec?: number | null;
    /** UTC epoch seconds. */
    billingCycleEndSec: number;
    currencyCode: string;
    timeZone: string;
    profiles: SmartShiftLoadProfileDTO[];
}

export type SmartShiftProjectionKind = 'forecast' | 'history' | 'flat';
export type SmartShiftUnavailableReason =
    | 'invalidInput'
    | 'missingTariff'
    | 'incompleteBalance'
    | 'staleBalance'
    | 'incompleteCoverage'
    | 'incompleteContext'
    | 'noFittingRun'
    | 'noEnergyNeeded';

export interface SmartShiftBalancePointDTO {
    date: number;
    kwh: number;
}

export interface SmartShiftBalanceLaneDTO {
    periodKey: string;
    startKwh: number;
    recommended: SmartShiftBalancePointDTO[];
    startNow: SmartShiftBalancePointDTO[];
    projectedKwh: number;
    projectedAfterRecommendedKwh: number;
    projectedAfterStartNowKwh: number;
}

export type SmartShiftSafetyDTO =
    | { kind: 'nowSafe' }
    | { kind: 'nowUnsafe'; periodKey: string }
    | { kind: 'noSafeStart'; periodKey: string };

export interface SmartShiftComparisonDTO {
    costNow: number;
    recommendedStart: number;
    recommendedEnd: number;
    recommendedCost: number;
    savings: number;
    bestAlternativeSavings: number;
    estimatedSolarContribution: number;
    horizonStart: number;
    horizonEnd: number;
    evaluatedStarts: number[];
    assumptions: string[];
    hasUnobservedBalance: boolean;
    lanes: SmartShiftBalanceLaneDTO[];
    periodSwitches: number[];
    projectionEnd: number;
    projectionEndsAtRateChange: boolean;
    safetyEnd: number;
    safety: SmartShiftSafetyDTO;
    ruledOut?: { start: number; cost: number; periodKey: string } | null;
    usesHistory: boolean;
}

export interface SmartShiftEvaluationDTO {
    profileId: string;
    projection?: SmartShiftProjectionKind | null;
    forecastUnavailableReason?: SmartShiftUnavailableReason | null;
    comparison?: SmartShiftComparisonDTO | null;
    unavailableReason?: SmartShiftUnavailableReason | null;
}

export interface SmartShiftEvaluateOutput {
    evaluations: SmartShiftEvaluationDTO[];
    minorUnit: number;
}

export interface SmartShiftDefaultsDTO {
    carCapacityKwh: number;
    carInitialSOC: number;
    carTargetSOC: number;
    carLevel: 'level1' | 'level2';
    carEnergyKwh: number;
    carDurationHours: number;
    dishwasherKwh: number;
    dishwasherHours: number;
    washerKwh: number;
    washerHours: number;
    dryerKwh: number;
    dryerHours: number;
    comboKwh: number;
    comboHours: number;
    customExampleKwh: number;
    customExampleHours: number;
}

export interface SmartShiftProfileDraftDTO {
    name: string;
    kind: 'car' | 'appliance' | 'custom';
    energyKwh: number;
    durationHours: number;
    carSettings?: SmartShiftCarSettingsDTO | null;
    size?: 'small' | 'medium' | 'large' | null;
    actionVerb?: string | null;
    symbol?: string | null;
    energyStepKwh: number;
    editorTitle: string;
}

export interface SmartShiftJobTemplateDTO {
    id: string;
    title: string;
    subtitle: string;
    symbol: string;
    draft: SmartShiftProfileDraftDTO;
}

export interface SmartShiftJobSizePresetDTO {
    size: 'small' | 'medium' | 'large';
    title: string;
    defaultEnergyKwh: number;
    energyStepKwh: number;
    defaultDurationHours: number;
}

export interface SmartShiftJobMetadataDTO {
    defaults: SmartShiftDefaultsDTO;
    defaultProfiles: SmartShiftLoadProfileDTO[];
    jobTemplates: SmartShiftJobTemplateDTO[];
    jobSizes: SmartShiftJobSizePresetDTO[];
    maximumCarCapacityKwh: number;
    carChargeStep: number;
}

export interface SmartShiftCarEstimateInput {
    capacityKwh: number;
    initialStateOfCharge: number;
    targetStateOfCharge: number;
    chargingLevel: 'level1' | 'level2';
    snapStatesOfCharge?: boolean;
}

export interface SmartShiftCarEstimateOutput {
    batteryKwh: number;
    wallKwh: number;
    durationHours: number;
    initialStateOfCharge: number;
    targetStateOfCharge: number;
}

export async function evaluateSmartShiftWasm(
    input: SmartShiftEvaluateInput,
): Promise<SmartShiftEvaluateOutput> {
    const startSec = Math.min(input.nowSec, input.balanceSourceTimeSec ?? input.nowSec);
    let endSec = Math.max(input.nowSec, input.billingCycleEndSec);
    for (const interval of input.intervals ?? []) {
        if (interval.periodEnd > endSec) endSec = interval.periodEnd;
    }
    const siteTimeZone = buildSiteTimeZone(input.timeZone, startSec, endSec);
    return callPWUsageCoreJson<unknown, SmartShiftEvaluateOutput>(
        'smart_shift_evaluate',
        {
            now: input.nowSec,
            timing: input.timing,
            forecastAvailable: input.forecastAvailable,
            intervals: input.intervals ?? null,
            context: input.context ?? null,
            balanceSourceTime: input.balanceSourceTimeSec ?? null,
            billingCycleEnd: input.billingCycleEndSec,
            currencyCode: input.currencyCode,
            siteTimeZone,
            profiles: input.profiles,
        },
    );
}

export async function getSmartShiftJobMetadataWasm(): Promise<SmartShiftJobMetadataDTO> {
    return callPWUsageCoreJson<Record<string, never>, SmartShiftJobMetadataDTO>(
        'smart_shift_job_metadata',
        {},
    );
}

export async function estimateCarChargeWasm(
    input: SmartShiftCarEstimateInput,
): Promise<SmartShiftCarEstimateOutput> {
    return callPWUsageCoreJson('smart_shift_car_estimate', {
        capacityKwh: input.capacityKwh,
        initialStateOfCharge: input.initialStateOfCharge,
        targetStateOfCharge: input.targetStateOfCharge,
        chargingLevel: input.chargingLevel,
        snapStatesOfCharge: input.snapStatesOfCharge ?? false,
    });
}
