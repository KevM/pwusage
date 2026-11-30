import { afterEach, expect, it, vi } from 'vitest';
import { refreshSolarAnalysisWeather, weatherLocation } from './solar-analysis-weather';

const location = weatherLocation(40, -91, 'America/Chicago');
const cached = { location, from: '2026-01-01', through: '2026-01-02', rainDays: ['2026-01-01'], snowDays: [] };
afterEach(() => vi.unstubAllGlobals());

it('serves covered dates without another provider request', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const result = await refreshSolarAnalysisWeather(location, '2026-01-01', '2026-01-02', cached);
    expect(result).toEqual({ weather: cached, requests: 0, complete: true });
    expect(fetcher).not.toHaveBeenCalled();
});

it('only requests the next missing dates and appends their precipitation', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({
        daily_units: { rain_sum: 'mm', snowfall_sum: 'cm' },
        daily: { time: ['2026-01-03'], rain_sum: [null], snowfall_sum: [1] },
    }));
    vi.stubGlobal('fetch', fetcher);
    const result = await refreshSolarAnalysisWeather(location, '2026-01-01', '2026-01-03', cached);
    const url: URL = fetcher.mock.calls[0][0];
    expect(url.hostname).toBe('archive-api.open-meteo.com');
    expect(url.searchParams.get('start_date')).toBe('2026-01-03');
    expect(url.searchParams.get('end_date')).toBe('2026-01-03');
    expect(result).toEqual({
        weather: { ...cached, through: '2026-01-03', snowDays: ['2026-01-03'] }, requests: 1, complete: true,
    });
});

it('preserves known weather when the archive is rate limited', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 429 })));
    expect(await refreshSolarAnalysisWeather(location, '2026-01-01', '2026-01-03', cached)).toEqual({
        weather: cached, requests: 1, complete: false,
    });
});
