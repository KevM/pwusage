import { buildSiteTimeZone, callPWUsageCoreJson } from './pwusage-core-wasm';

export interface SolarLayoutSample {
    /** UTC epoch seconds. */
    timestampSec: number;
    solarWh: number;
}

export interface SolarLayoutDetectInput {
    samples: SolarLayoutSample[];
    latitude: number;
    longitude: number;
    timeZone: string;
    /** Optional UTC epoch seconds recorded on `forecastLayout.detectedAt`. */
    detectedAtSec?: number;
}

export interface DetectedSolarPlane {
    azimuth: number;
    tilt: number;
    dcKwp: number;
    effectiveKw: number;
    azimuthRange90: [number, number];
    tiltRange90: [number, number];
}

export type DetectedSolarLayoutStatus = 'detected' | 'low-confidence' | 'not-enough-history' | 'failed';
export type DetectedSolarLayoutShortfall =
    | 'few-producing-days'
    | 'no-daylight-production'
    | 'few-clear-samples'
    | 'few-usable-clear-days'
    | 'no-plane-fit';

export interface DetectedSolarLayoutDTO {
    status: DetectedSolarLayoutStatus;
    confidence?: string | null;
    reasons: string[];
    planes: DetectedSolarPlane[];
    acClipKw?: number | null;
    historyDays: number;
    clearDays: number;
    firstDay?: string | null;
    lastDay?: string | null;
    shortfall?: DetectedSolarLayoutShortfall | null;
}

export interface SolarLayoutPlaneDTO {
    azimuth: number;
    tilt: number;
    dcKwp: number;
}

export interface SolarLayoutDTO {
    planes: SolarLayoutPlaneDTO[];
    acClipKw?: number | null;
    confidence: 'high' | 'medium' | 'low';
    /** UTC epoch seconds. */
    detectedAt?: number | null;
    isManual?: boolean | null;
}

export type SolarLayoutHistoryOutlook = 'usable' | 'moreHistoryMayHelp' | 'needsOtherAction';

export interface SolarLayoutDetectOutput {
    result: DetectedSolarLayoutDTO;
    forecastLayout?: SolarLayoutDTO | null;
    historyOutlook: SolarLayoutHistoryOutlook;
}

export interface SolarLayoutReadinessInput {
    samples: SolarLayoutSample[];
    latitude: number;
    longitude: number;
    timeZone: string;
}

export interface SolarLayoutReadinessOutput {
    producingDays: number;
    isReady: boolean;
    daysNeeded: number;
}

export type SolarDayType = 'clear' | 'cloudy' | 'none';

export interface SolarDayClassificationOutput {
    days: Record<string, SolarDayType>;
    clearDays: number;
    producingDays: number;
}

export type SiteHistoryTarget = 'clear15' | 'clear40' | 'producing180';

export type SiteHistoryFinishReason =
    | 'layoutFound'
    | 'layoutAlreadyUsable'
    | 'reachedHistoryStart'
    | 'reachedOneYear'
    | 'noSolarProduction'
    | 'locationNeeded'
    | 'detectorNeedsOtherAction'
    | 'historyUnavailable';

export interface SiteHistoryCheckpointEvalInput {
    checkedDays: number;
    sortedCheckedDays?: number | null;
    lastAssessedCheckedDays: number;
    detectedTargets?: SiteHistoryTarget[] | null;
    clearDays: number;
    producingDays: number;
    hasLocation: boolean;
    layoutConfidence?: 'high' | 'medium' | null;
    lastDetectionResult?: DetectedSolarLayoutDTO | null;
    atBound: boolean;
    recentDays: number;
    initialCheckpointDays: number;
}

export interface SiteHistoryCheckpointEvalOutput {
    sortDue: boolean;
    detectionDue: boolean;
    reachedTargets: SiteHistoryTarget[];
    finishReason: SiteHistoryFinishReason | null;
}

export interface DayLedgerEncoded {
    firstDay: string | null;
    types: string;
}

function parseUtcDayNumber(day: string): number {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!match) {
        throw new Error(`Invalid site-local day key: ${day}`);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const date = Number(match[3]);
    return Math.floor(Date.UTC(year, month - 1, date) / 86_400_000);
}

function formatUtcDayNumber(dayNumber: number): string {
    return new Date(dayNumber * 86_400_000).toISOString().slice(0, 10);
}

function dayTypeToChar(type: SolarDayType): string {
    switch (type) {
        case 'clear':
            return 'c';
        case 'cloudy':
            return 'o';
        case 'none':
            return 'n';
    }
}

function charToDayType(char: string): SolarDayType | null {
    switch (char) {
        case 'c':
            return 'clear';
        case 'o':
            return 'cloudy';
        case 'n':
            return 'none';
        default:
            return null;
    }
}

export function encodeDayLedger(days: Record<string, SolarDayType>): DayLedgerEncoded {
    const sorted = Object.keys(days).sort();
    if (sorted.length === 0) {
        return { firstDay: null, types: '' };
    }
    const firstDay = sorted[0];
    const lastDay = sorted[sorted.length - 1];
    const firstNum = parseUtcDayNumber(firstDay);
    const span = parseUtcDayNumber(lastDay) - firstNum;
    const chars = new Array<string>(span + 1).fill('-');
    for (const day of sorted) {
        const offset = parseUtcDayNumber(day) - firstNum;
        if (offset >= 0 && offset < chars.length) {
            chars[offset] = dayTypeToChar(days[day]);
        }
    }
    return { firstDay, types: chars.join('') };
}

export function decodeDayLedger(firstDay: string | null, types: string): Record<string, SolarDayType> {
    if (!firstDay || types.length === 0) {
        return {};
    }
    const firstNum = parseUtcDayNumber(firstDay);
    const result: Record<string, SolarDayType> = {};
    for (let index = 0; index < types.length; index += 1) {
        const type = charToDayType(types[index]);
        if (type !== null) {
            result[formatUtcDayNumber(firstNum + index)] = type;
        }
    }
    return result;
}

function sampleBounds(samples: SolarLayoutSample[]): { start: number; end: number } {
    if (samples.length === 0) {
        const nowSec = Math.floor(Date.now() / 1000);
        return { start: nowSec, end: nowSec };
    }
    let start = samples[0].timestampSec;
    let end = samples[0].timestampSec;
    for (const sample of samples) {
        if (sample.timestampSec < start) start = sample.timestampSec;
        if (sample.timestampSec > end) end = sample.timestampSec;
    }
    return { start, end };
}

export async function detectSolarLayoutWasm(input: SolarLayoutDetectInput): Promise<SolarLayoutDetectOutput> {
    const { start, end } = sampleBounds(input.samples);
    const siteTimeZone = buildSiteTimeZone(input.timeZone, start, end);
    return callPWUsageCoreJson('solar_layout_detect', {
        timestamps: input.samples.map(sample => sample.timestampSec),
        solarWh: input.samples.map(sample => sample.solarWh),
        latitude: input.latitude,
        longitude: input.longitude,
        siteTimeZone,
        detectedAt: input.detectedAtSec ?? null,
    });
}

export async function checkSolarLayoutReadinessWasm(
    input: SolarLayoutReadinessInput,
): Promise<SolarLayoutReadinessOutput> {
    const { start, end } = sampleBounds(input.samples);
    const siteTimeZone = buildSiteTimeZone(input.timeZone, start, end);
    return callPWUsageCoreJson('solar_layout_readiness', {
        timestamps: input.samples.map(sample => sample.timestampSec),
        solarWh: input.samples.map(sample => sample.solarWh),
        latitude: input.latitude,
        longitude: input.longitude,
        siteTimeZone,
    });
}

export async function classifySolarDaysWasm(
    input: SolarLayoutReadinessInput,
): Promise<SolarDayClassificationOutput> {
    const { start, end } = sampleBounds(input.samples);
    const siteTimeZone = buildSiteTimeZone(input.timeZone, start, end);
    return callPWUsageCoreJson('solar_layout_classify_days', {
        timestamps: input.samples.map(sample => sample.timestampSec),
        solarWh: input.samples.map(sample => sample.solarWh),
        latitude: input.latitude,
        longitude: input.longitude,
        siteTimeZone,
    });
}

export async function evaluateHistoryCheckpointWasm(
    input: SiteHistoryCheckpointEvalInput,
): Promise<SiteHistoryCheckpointEvalOutput> {
    const response = await callPWUsageCoreJson<unknown, SiteHistoryCheckpointEvalOutput>(
        'site_history_checkpoint_eval',
        {
            checkedDays: input.checkedDays,
            sortedCheckedDays: input.sortedCheckedDays ?? null,
            lastAssessedCheckedDays: input.lastAssessedCheckedDays,
            detectedTargets: input.detectedTargets ?? null,
            clearDays: input.clearDays,
            producingDays: input.producingDays,
            hasLocation: input.hasLocation,
            layoutConfidence: input.layoutConfidence ?? null,
            lastDetectionResult: input.lastDetectionResult ?? null,
            atBound: input.atBound,
            recentDays: input.recentDays,
            initialCheckpointDays: input.initialCheckpointDays,
        },
    );
    return {
        sortDue: response.sortDue,
        detectionDue: response.detectionDue,
        reachedTargets: response.reachedTargets,
        finishReason: response.finishReason ?? null,
    };
}
