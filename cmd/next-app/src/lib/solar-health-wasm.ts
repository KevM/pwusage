import { parseSiteLocalDateToMidnight } from './date-utils';
import type { EnergyHistoryDay } from './prototypes/compact-history-store';
import { callPWUsageCoreJson } from './pwusage-core-wasm';
import type { FlowDayInput } from './savings-wasm';
import type { SiteSolarLayoutRow } from './solar-layout-repo';

export interface SolarHealthWeather {
    rainDays: string[];
    snowDays: string[];
}

interface SolarHealthWasmResult {
    source: 'manual' | 'detected';
    // The app decodes these PWUsageCore models. The web uses the summary below.
    report?: Record<string, unknown>;
    inspection?: Record<string, unknown>;
    score?: {
        scoreVsNew: number;
        comparedMonths: number;
        ratedEfficiency: number;
        bandPercent: number;
        isProvisional: boolean;
        perDirection: { azimuth: number; factor: number }[];
    };
    findings: {
        id: string;
        kind: string;
        title: string;
        detail: string;
        clearDays: number;
        confidence: 'initial' | 'confident';
        meetsMinimumEvidence: boolean;
    }[];
    trend: {
        years: { year: number; factor: number; clearDays: number }[];
        months: { year: number; month: number; factor: number; clearDays: number }[];
        agingPercentPerYear?: number;
        expectedAgingPercentPerYear?: number;
        agingConfidence?: 'initial' | 'confident';
        hasEnoughHistoryForTrend: boolean;
    };
    potentialVsActual?: { day: string; expectedKwh: number; actualKwh: number; isAsNew: boolean };
}

export interface SolarHealthYearOutput {
    year: Record<string, unknown>;
    clippedInputs?: Record<string, unknown>;
}

export interface SolarHealthYearCacheEntry {
    key: string;
    /** Null when the year had no usable solar history. */
    output: SolarHealthYearOutput | null;
    /** How long the year took to compute, for the refresh budget. */
    ms?: number;
}

export interface SolarHealthYearCache {
    years: Record<string, SolarHealthYearCacheEntry>;
}

function layoutId(system: number, face = 0): string {
    const suffix = (system * 1000 + face).toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${suffix}`;
}

function collectSolarSamples(days: EnergyHistoryDay[]) {
    const timestamps: number[] = [];
    const solarWh: number[] = [];
    for (const day of days) {
        for (const sample of day.samples) {
            const offset = +sample.timestamp - +day.dayStart;
            if (offset < 0 || offset % 300000 !== 0 || offset / 300000 >= day.expectedSlots) continue;
            const energy = Math.fround(Math.round(sample.solarWh * 10) / 10);
            if (!Number.isFinite(energy) || energy < 0) continue;
            timestamps.push(+sample.timestamp / 1000);
            solarWh.push(energy);
        }
    }
    return { timestamps, solarWh };
}

/** The same samples as `collectSolarSamples`, from `/days` flow slots (already rounded to 0.1 Wh). */
function collectFlowSolarSamples(days: Pick<FlowDayInput, 'dayStart' | 'solarWh'>[]) {
    const timestamps: number[] = [];
    const solarWh: number[] = [];
    for (const day of days) {
        day.solarWh.forEach((value, slot) => {
            if (value === null) return;
            const energy = Math.fround(Math.round(value * 10) / 10);
            if (!Number.isFinite(energy) || energy < 0) return;
            timestamps.push(day.dayStart + slot * 300);
            solarWh.push(energy);
        });
    }
    return { timestamps, solarWh };
}

function serializeManualLayout(row: SiteSolarLayoutRow, timeZone: string) {
    return row.manualLayout && {
        systems: row.manualLayout.systems.map(({ installMonth, installYear, ...system }, systemIndex) => ({
            ...system,
            id: system.id ?? layoutId(systemIndex + 1),
            installDate: installMonth && installYear
                ? +parseSiteLocalDateToMidnight(
                    `${installYear}-${String(installMonth).padStart(2, '0')}-01`, timeZone,
                ) / 1000
                : undefined,
            faces: system.faces.map((face, faceIndex) => ({
                ...face,
                id: face.id ?? layoutId(systemIndex + 1, faceIndex + 1),
            })),
        })),
    };
}

export function makeSolarHealthWasmInput(
    days: EnergyHistoryDay[],
    row: SiteSolarLayoutRow,
    timeZone: string,
    now: Date,
    weather?: SolarHealthWeather,
) {
    const { timestamps, solarWh } = collectSolarSamples(days);
    return {
        timestamps, solarWh, latitude: row.latitude, longitude: row.longitude,
        timeZone, manual: serializeManualLayout(row, timeZone), detected: row.result, weather, now: +now / 1000,
    };
}

export function makeSolarHealthYearWasmInput(
    year: number,
    days: EnergyHistoryDay[],
    row: SiteSolarLayoutRow,
    timeZone: string,
    weather?: SolarHealthWeather,
) {
    const { timestamps, solarWh } = collectSolarSamples(days);
    return {
        year, timestamps, solarWh, latitude: row.latitude, longitude: row.longitude,
        timeZone, manual: serializeManualLayout(row, timeZone), detected: row.result, weather,
    };
}

/** `makeSolarHealthYearWasmInput` from flow days (a year file or `flowDayInput`); the same input for the same days. */
export function makeSolarHealthYearWasmInputFromFlows(
    year: number,
    days: Pick<FlowDayInput, 'dayStart' | 'solarWh'>[],
    row: SiteSolarLayoutRow,
    timeZone: string,
    weather?: SolarHealthWeather,
) {
    const { timestamps, solarWh } = collectFlowSolarSamples(days);
    return {
        year, timestamps, solarWh, latitude: row.latitude, longitude: row.longitude,
        timeZone, manual: serializeManualLayout(row, timeZone), detected: row.result, weather,
    };
}

export function makeSolarHealthFinishWasmInput(
    years: SolarHealthYearOutput[],
    row: SiteSolarLayoutRow,
    timeZone: string,
    now: Date,
    weather?: SolarHealthWeather,
) {
    return {
        years, latitude: row.latitude, longitude: row.longitude,
        timeZone, manual: serializeManualLayout(row, timeZone), detected: row.result, weather, now: +now / 1000,
    };
}

export function evaluateSolarHealthWasm(input: ReturnType<typeof makeSolarHealthWasmInput>) {
    return callPWUsageCoreJson<typeof input, SolarHealthWasmResult>('solar_health_evaluate', input);
}

export function evaluateSolarHealthYearWasm(input: ReturnType<typeof makeSolarHealthYearWasmInput>) {
    return callPWUsageCoreJson<typeof input, SolarHealthYearOutput>('solar_health_evaluate_year', input);
}

export function finishSolarHealthWasm(input: ReturnType<typeof makeSolarHealthFinishWasmInput>) {
    return callPWUsageCoreJson<typeof input, SolarHealthWasmResult>('solar_health_finish', input);
}
