import { parseSiteLocalDateToMidnight } from './date-utils';
import type { EnergyHistoryDay } from './prototypes/compact-history-store';
import { callPWUsageCoreJson } from './pwusage-core-wasm';
import type { SiteSolarLayoutRow } from './solar-layout-repo';

export interface SolarHealthWeather {
    rainDays: string[];
    snowDays: string[];
}

interface SolarHealthWasmResult {
    source: 'manual' | 'detected';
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

function layoutId(system: number, face = 0): string {
    const suffix = (system * 1000 + face).toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${suffix}`;
}

export function makeSolarHealthWasmInput(
    days: EnergyHistoryDay[],
    row: SiteSolarLayoutRow,
    timeZone: string,
    now: Date,
    weather?: SolarHealthWeather,
) {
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
    const manual = row.manualLayout && {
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
    return {
        timestamps, solarWh, latitude: row.latitude, longitude: row.longitude,
        timeZone, manual, detected: row.result, weather, now: +now / 1000,
    };
}

export function evaluateSolarHealthWasm(input: ReturnType<typeof makeSolarHealthWasmInput>) {
    return callPWUsageCoreJson<typeof input, SolarHealthWasmResult>('solar_health_evaluate', input);
}
