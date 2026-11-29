import type { SolarForecastIntervalDTO } from '@/lib/solar-forecast-wasm';

export interface TodayForecastPoint {
    /** Epoch ms (interval midpoint). */
    t: number;
    kw: number;
}

export interface TodayForecast {
    points: TodayForecastPoint[];
    axisEnd: Date;
    peakKw: number;
    nowKw: number;
}

/** How far the chart runs past the last forecast production. */
export const FORECAST_TAIL_MS = 30 * 60 * 1000;

/**
 * Turns forecast intervals into today's chart points, the x-axis end and the
 * kW expected right now. Returns null when today has no forecast production.
 */
export function buildTodayForecast(
    intervals: SolarForecastIntervalDTO[],
    todayStart: Date,
    dayEnd: Date,
    now: Date,
): TodayForecast | null {
    const startMs = todayStart.getTime();
    const endMs = dayEnd.getTime();
    const nowMs = now.getTime();

    const today = intervals
        .map((i) => ({ start: i.periodStart * 1000, end: i.periodEnd * 1000, kw: i.powerKw }))
        .filter((i) => i.start >= startMs && i.end <= endMs)
        .sort((a, b) => a.start - b.start);

    const firstIdx = today.findIndex((i) => i.kw > 0);
    if (firstIdx === -1) return null;
    let lastIdx = today.length - 1;
    while (today[lastIdx].kw <= 0) lastIdx--;

    const kept = today.slice(Math.max(0, firstIdx - 1), lastIdx + 2);
    const points = kept.map((i) => ({ t: (i.start + i.end) / 2, kw: i.kw }));
    const peakKw = Math.max(...kept.map((i) => i.kw));
    const axisEndMs = Math.min(endMs, Math.max(nowMs, today[lastIdx].end + FORECAST_TAIL_MS));
    const current = today.find((i) => i.start <= nowMs && nowMs < i.end);

    return { points, axisEnd: new Date(axisEndMs), peakKw, nowKw: current?.kw ?? 0 };
}
