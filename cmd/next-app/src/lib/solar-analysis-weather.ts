import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { formatOpenMeteoCoord } from './open-meteo-client';
import type { WeatherSnapshot } from './solar-analysis-contract';

const archiveSchema = z.object({
    daily_units: z.object({ rain_sum: z.literal('mm'), snowfall_sum: z.literal('cm') }),
    daily: z.object({
        time: z.array(z.string()),
        rain_sum: z.array(z.number().nullable()),
        snowfall_sum: z.array(z.number().nullable()),
    }),
});

export function weatherLocation(latitude: number, longitude: number, timeZone: string) {
    return [formatOpenMeteoCoord(latitude), formatOpenMeteoCoord(longitude), timeZone].join('|');
}

function offset(date: string, days: number) {
    return Temporal.PlainDate.from(date).add({ days }).toString();
}

export async function refreshSolarAnalysisWeather(
    location: string, from: string, through: string, existing: WeatherSnapshot | null,
): Promise<{ weather: WeatherSnapshot | null; requests: number; complete: boolean }> {
    const cached = existing?.location === location ? existing : null;
    if (from > through) return { weather: null, requests: 0, complete: true };
    if (cached && cached.from <= from && cached.through >= through) {
        return { weather: cached, requests: 0, complete: true };
    }

    const overlaps = cached && cached.from <= offset(through, 1) && cached.through >= offset(from, -1);
    const start = overlaps && cached.from <= from ? offset(cached.through, 1) : from;
    const end = overlaps && cached.from > from ? offset(cached.from, -1) : through;
    const [latitude, longitude, timezone] = location.split('|');
    const url = new URL('https://archive-api.open-meteo.com/v1/archive');
    url.search = new URLSearchParams({
        latitude, longitude, timezone, models: 'era5', daily: 'rain_sum,snowfall_sum',
        start_date: start, end_date: end,
    }).toString();

    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store' });
        if (!response.ok) return { weather: cached, requests: 1, complete: false };
        const { daily } = archiveSchema.parse(await response.json());
        const count = Temporal.PlainDate.from(start).until(Temporal.PlainDate.from(end)).days + 1;
        if (daily.time.length !== count || daily.rain_sum.length !== count || daily.snowfall_sum.length !== count ||
            daily.time.some((date, index) => date !== offset(start, index))) {
            return { weather: cached, requests: 1, complete: false };
        }
        const weather = {
            location,
            from: overlaps && cached.from < start ? cached.from : start,
            through: overlaps && cached.through > end ? cached.through : end,
            rainDays: [...(overlaps ? cached.rainDays : []), ...daily.time.filter((_, i) => (daily.rain_sum[i] ?? 0) > 0)],
            snowDays: [...(overlaps ? cached.snowDays : []), ...daily.time.filter((_, i) => (daily.snowfall_sum[i] ?? 0) > 0)],
        };
        return { weather, requests: 1, complete: weather.from <= from && weather.through >= through };
    } catch {
        return { weather: cached, requests: 1, complete: false };
    }
}
