import { describe, it, expect } from 'vitest';
import { buildTodayForecast } from './today-chart-forecast';
import type { SolarForecastIntervalDTO } from '@/lib/solar-forecast-wasm';

const todayStart = new Date('2026-06-01T00:00:00Z');
const dayEnd = new Date('2026-06-02T00:00:00Z');
const QUARTER = 15 * 60;

/** 15-minute intervals over a UTC day: zero outside 06:00-18:00, triangle peaking at 5 kW at 12:00. */
function dayIntervals(base: Date, peak = 5): SolarForecastIntervalDTO[] {
    const out: SolarForecastIntervalDTO[] = [];
    const baseSec = base.getTime() / 1000;
    for (let i = 0; i < 96; i++) {
        const hour = (i * 15) / 60; // interval start; the 12:00 interval is the apex
        const powerKw = hour >= 6 && hour < 18 ? Math.max(0.1, peak * (1 - Math.abs(hour - 12) / 6)) : 0;
        out.push({ periodStart: baseSec + i * QUARTER, periodEnd: baseSec + (i + 1) * QUARTER, powerKw });
    }
    return out;
}

const at = (hhmm: string) => new Date(`2026-06-01T${hhmm}:00Z`);

describe('buildTodayForecast', () => {
    it('returns null when every interval is zero', () => {
        const zero = dayIntervals(todayStart).map((i) => ({ ...i, powerKw: 0 }));
        expect(buildTodayForecast(zero, todayStart, dayEnd, at('10:00'))).toBeNull();
    });

    it('returns null for an empty list', () => {
        expect(buildTodayForecast([], todayStart, dayEnd, at('10:00'))).toBeNull();
    });

    it('drops intervals outside today', () => {
        const yesterday = dayIntervals(new Date('2026-05-31T00:00:00Z'), 9);
        const tomorrow = dayIntervals(dayEnd, 9);
        const result = buildTodayForecast([...yesterday, ...dayIntervals(todayStart), ...tomorrow], todayStart, dayEnd, at('10:00'));
        expect(result).not.toBeNull();
        for (const p of result!.points) {
            expect(p.t).toBeGreaterThanOrEqual(todayStart.getTime());
            expect(p.t).toBeLessThan(dayEnd.getTime());
        }
        expect(result!.peakKw).toBe(5);
    });

    it('keeps one zero point at each end', () => {
        const { points } = buildTodayForecast(dayIntervals(todayStart), todayStart, dayEnd, at('10:00'))!;
        expect(points[0].kw).toBe(0);
        expect(points[1].kw).toBeGreaterThan(0);
        expect(points.at(-1)!.kw).toBe(0);
        expect(points.at(-2)!.kw).toBeGreaterThan(0);
    });

    it('extends the axis 30 minutes past the last production', () => {
        const result = buildTodayForecast(dayIntervals(todayStart), todayStart, dayEnd, at('10:00'))!;
        expect(result.axisEnd.toISOString()).toBe('2026-06-01T18:30:00.000Z');
    });

    it('axis ends at now after sunset', () => {
        const now = at('21:00');
        const result = buildTodayForecast(dayIntervals(todayStart), todayStart, dayEnd, now)!;
        expect(result.axisEnd.getTime()).toBe(now.getTime());
        expect(result.nowKw).toBe(0);
        expect(result.points.length).toBeGreaterThan(0);
    });

    it('caps the axis at dayEnd', () => {
        const late = dayIntervals(todayStart).map((i, idx) => (idx >= 80 ? { ...i, powerKw: 1 } : i));
        const result = buildTodayForecast(late, todayStart, dayEnd, at('10:00'))!;
        expect(result.axisEnd.getTime()).toBe(dayEnd.getTime());
    });

    it('nowKw is the interval containing now', () => {
        const intervals = dayIntervals(todayStart);
        const expected = intervals.find((i) => i.periodStart === at('12:00').getTime() / 1000)!.powerKw;
        const result = buildTodayForecast(intervals, todayStart, dayEnd, at('12:05'))!;
        expect(result.nowKw).toBe(expected);
    });
});
