import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(), timeline: vi.fn(), layout: vi.fn(), readDays: vi.fn(),
    claim: vi.fn(), finish: vi.fn(), savings: vi.fn(),
    healthYear: vi.fn(), healthFinish: vi.fn(), weather: vi.fn(),
}));
vi.mock('./db', () => ({ pool: { query: mocks.query } }));
vi.mock('./tariff-timeline-repo', () => ({ TariffTimelineRepo: class { getTimeline = mocks.timeline; } }));
vi.mock('./solar-layout-repo', () => ({ SolarLayoutRepo: class { getBySiteId = mocks.layout; } }));
vi.mock('./settled-solar-archive-cache', () => ({ readEnergyDaysWithSettledCache: mocks.readDays }));
vi.mock('./solar-analysis-repo', () => ({ claimSolarAnalysis: mocks.claim, finishSolarAnalysis: mocks.finish }));
vi.mock('./savings-wasm', () => ({ makeSavingsWasmInput: vi.fn(), evaluateSavingsWasm: mocks.savings }));
vi.mock('./solar-analysis-weather', () => ({
    weatherLocation: vi.fn(() => '30.00|-97.00|America/Chicago'),
    refreshSolarAnalysisWeather: mocks.weather,
}));
vi.mock('./solar-health-wasm', () => ({
    makeSolarHealthYearWasmInput: vi.fn((year: number) => ({ year })),
    evaluateSolarHealthYearWasm: mocks.healthYear,
    makeSolarHealthFinishWasmInput: vi.fn((years: unknown[]) => ({ years })),
    finishSolarHealthWasm: mocks.healthFinish,
}));

import { IoDeadlineError, ioSignal, withIoDeadline } from './io-deadline';
import { refreshNextSolarAnalysis } from './solar-analysis-service';

const now = new Date('2026-11-29T22:10:00Z');
const dayStart = new Date('2026-11-29T06:00:00Z');
const history = { billing_start_day: 11, first: dayStart, last: dayStart, revision: 'history-1', days: 1 };
const timeline = {
    timezone: 'America/Chicago', currency: 'USD', periods: [{}], referencePeriods: [{}],
    battery: null, systemCosts: { siteInstalled: '2026-01-01' }, holidayDates: [], reattribution: null,
};
const layout = {
    latitude: 30.27, longitude: -97.74, result: { planes: [{ azimuth: 180, tilt: 20, watts: 8000 }] }, manualLayout: null,
};
const claim = { site_id: 'site-1', lease_until: now, revision: null, result: null, weather: null, health_years: null };

beforeEach(() => {
    vi.resetAllMocks();
    mocks.query.mockResolvedValue({ rows: [history] });
    mocks.layout.mockResolvedValue(null);
    mocks.timeline.mockResolvedValue(timeline);
    mocks.claim.mockResolvedValue(claim);
    mocks.readDays.mockResolvedValue([{ dayStart, status: 'open', fetchedAt: now, expectedSlots: 288, samples: [{}] }]);
    mocks.savings.mockResolvedValue({ lifetime: { daysWithData: 1 } });
    mocks.weather.mockResolvedValue({
        weather: { location: '30.00|-97.00|America/Chicago', from: '2025-01-01', through: '2026-11-22', rainDays: [], snowDays: [] },
        requests: 0,
        complete: true,
    });
    mocks.healthYear.mockImplementation(async ({ year }: { year: number }) => ({ year: { year }, clippedInputs: undefined }));
    mocks.healthFinish.mockResolvedValue({ source: 'detected', findings: [], trend: { years: [], months: [], hasEnoughHistoryForTrend: false } });
    mocks.finish.mockResolvedValue(true);
});

it('discards a computation when a history backfill changes the revision during refresh', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [history] })
        .mockResolvedValueOnce({ rows: [{ ...history, revision: 'history-2' }] });
    await refreshNextSolarAnalysis(now);
    expect(mocks.savings).toHaveBeenCalledOnce();
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(claim, 60);
});

it('checks an unchanged snapshot without reading history again', async () => {
    await refreshNextSolarAnalysis(now);
    const update = mocks.finish.mock.calls[0][2];
    const cachedClaim = { ...claim, revision: update.revision, result: update.result, health_years: update.healthYears };
    mocks.claim.mockResolvedValue(cachedClaim);
    mocks.readDays.mockClear();
    mocks.finish.mockClear();

    await refreshNextSolarAnalysis(now);
    expect(mocks.readDays).not.toHaveBeenCalled();
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(cachedClaim, 3600);
});

it('marks Savings unavailable during repricing', async () => {
    mocks.timeline.mockResolvedValue({ ...timeline, reattribution: { status: 'pending' } });
    await refreshNextSolarAnalysis(now);
    expect(mocks.savings).not.toHaveBeenCalled();
    expect(mocks.finish).toHaveBeenCalledWith(claim, 3600, expect.objectContaining({
        result: expect.objectContaining({ savings: null, savingsUnavailable: 'repricing' }),
    }));
});

it('reuses cached years and checkpoints when the per-run year budget is exceeded', async () => {
    const day2024 = new Date('2024-06-01T05:00:00Z');
    const day2025 = new Date('2025-06-01T05:00:00Z');
    const day2026 = new Date('2026-06-01T05:00:00Z');
    mocks.layout.mockResolvedValue(layout);
    mocks.readDays.mockResolvedValue([
        { dayStart: day2024, status: 'complete', fetchedAt: day2024, expectedSlots: 288, samples: [{}] },
        { dayStart: day2025, status: 'complete', fetchedAt: day2025, expectedSlots: 288, samples: [{}] },
        { dayStart: day2026, status: 'open', fetchedAt: now, expectedSlots: 288, samples: [{}] },
    ]);

    let fakeNow = 0;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    mocks.healthYear.mockImplementation(async ({ year }: { year: number }) => {
        fakeNow += 25_000;
        return { year: { year }, clippedInputs: undefined };
    });

    try {
        await refreshNextSolarAnalysis(now);
        expect(mocks.healthYear).toHaveBeenCalledTimes(1);
        expect(mocks.healthFinish).not.toHaveBeenCalled();
        expect(mocks.savings).not.toHaveBeenCalled();
        const checkpointUpdate = mocks.finish.mock.calls[0][2];
        expect(mocks.finish).toHaveBeenCalledWith(claim, 10, expect.objectContaining({
            healthYears: { years: { '2024': expect.objectContaining({ output: { year: { year: 2024 } } }) } },
        }));
        expect(checkpointUpdate.result).toBeUndefined();
        expect(checkpointUpdate.revision).toBeUndefined();

        // Second run reuses 2024 without recomputing it and finishes 2025 within budget.
        fakeNow = 0;
        mocks.healthYear.mockClear();
        mocks.finish.mockClear();
        mocks.healthYear.mockImplementation(async ({ year }: { year: number }) => {
            fakeNow += 5_000;
            return { year: { year }, clippedInputs: undefined };
        });
        mocks.claim.mockResolvedValue({ ...claim, health_years: checkpointUpdate.healthYears });

        await refreshNextSolarAnalysis(now);
        expect(mocks.healthYear).toHaveBeenCalledTimes(2);
        expect(mocks.healthYear.mock.calls.map(c => c[0].year)).toEqual([2025, 2026]);
        expect(mocks.healthFinish).toHaveBeenCalledOnce();
        expect(mocks.savings).toHaveBeenCalledOnce();
    } finally {
        perfSpy.mockRestore();
    }
});

it('releases the claim with retry backoff even when the parent IoDeadline aborts', async () => {
    mocks.readDays.mockImplementation(
        () => new Promise((_, reject) => {
            const signal = ioSignal();
            signal?.addEventListener('abort', () => reject(new IoDeadlineError()), { once: true });
        }),
    );
    await expect(withIoDeadline(10, () => refreshNextSolarAnalysis(now))).rejects.toThrow();
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(claim, 900);
});

it('logs where the history read spent its time with the refresh', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    mocks.readDays.mockImplementation(async (params: { stats?: { r2Requests: number; r2Days: number; r2Ms: number } }) => {
        if (params.stats) {
            params.stats.r2Requests = 3;
            params.stats.r2Days = 1090;
            params.stats.r2Ms = 12.4;
        }
        return [{ dayStart, status: 'open', fetchedAt: now, expectedSlots: 288, samples: [{}] }];
    });
    await refreshNextSolarAnalysis(now);
    const refresh = info.mock.calls.find(([event]) => event === 'solar-analysis.refresh');
    expect(refresh?.[1]).toMatchObject({ readR2Requests: 3, readR2Days: 1090, readR2Ms: 12 });
    expect(refresh?.[1]).not.toHaveProperty('readCacheHits');
    info.mockRestore();
});
