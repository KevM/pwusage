import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(), timeline: vi.fn(), layout: vi.fn(), readDays: vi.fn(),
    claim: vi.fn(), finish: vi.fn(), savings: vi.fn(), savingsCycles: vi.fn(),
    healthYear: vi.fn(), healthFinish: vi.fn(), weather: vi.fn(), recordMonths: vi.fn(), hasMonth: vi.fn(), yearInput: vi.fn(), finishInput: vi.fn(),
}));
vi.mock('./db', () => ({ pool: { query: mocks.query } }));
vi.mock('./tariff-timeline-repo', () => ({ TariffTimelineRepo: class { getTimeline = mocks.timeline; } }));
vi.mock('./solar-layout-repo', () => ({ SolarLayoutRepo: class { getBySiteId = mocks.layout; } }));
vi.mock('./history-day-reads', () => ({ readEnergyHistoryDays: mocks.readDays }));
vi.mock('./history-archive/config', () => ({ objectStoreFromEnv: () => null }));
vi.mock('./solar-analysis-repo', () => ({
    claimSolarAnalysis: mocks.claim, finishSolarAnalysis: mocks.finish, readSolarAnalysisSavingsCycles: mocks.savingsCycles,
    recordSolarHealthMonths: mocks.recordMonths, hasSolarHealthMonth: mocks.hasMonth,
}));
vi.mock('./solar-analysis-savings', () => ({ evaluateSavingsIncremental: mocks.savings }));
vi.mock('./solar-analysis-weather', () => ({
    weatherLocation: vi.fn(() => '30.00|-97.00|America/Chicago'),
    refreshSolarAnalysisWeather: mocks.weather,
}));
vi.mock('./solar-health-wasm', () => ({
    makeSolarHealthYearWasmInputFromFlows: mocks.yearInput,
    evaluateSolarHealthYearWasm: mocks.healthYear,
    makeSolarHealthFinishWasmInput: mocks.finishInput,
    finishSolarHealthWasm: mocks.healthFinish,
}));

import { IoDeadlineError, ioSignal, withIoDeadline } from './io-deadline';
import { PWUsageCoreWasmError } from './pwusage-core-wasm';
import { refreshNextSolarAnalysis } from './solar-analysis-service';

const now = new Date('2026-11-29T22:10:00Z');
const dayStart = new Date('2026-11-29T06:00:00Z');
const history = {
    billing_start_day: 11, first: dayStart, last: dayStart, revision: 'history-1', days: 1,
    backfill_outcome: null as string | null,
};
const timeline = {
    timezone: 'America/Chicago', currency: 'USD', periods: [{}], referencePeriods: [{}],
    battery: null, systemCosts: { siteInstalled: '2026-01-01' }, holidayDates: [], reattribution: null,
};
const layout = {
    latitude: 30.27, longitude: -97.74, result: { planes: [{ azimuth: 180, tilt: 20, watts: 8000 }] }, manualLayout: null,
};
const claim = { site_id: 'site-1', lease_until: now, revision: null, result: null, weather: null, health_years: null };

/** Month digests for the analysed months; the history row for everything else. */
let digestRows: { month: string; digest: string }[] = [{ month: '2026-11', digest: 'm-2026-11' }];
function answer(row: typeof history) {
    return async (sql: string) => ({ rows: sql.includes("to_char(") ? digestRows : [row] });
}
/** A Savings evaluation that reads its days through the refresh's loader. */
const savingsReading = () => async (params: { loadDays: (from: Date, to: Date) => Promise<unknown> }) => {
    await params.loadDays(dayStart, now);
    return savingsDone();
};
const savingsDone = (savings: unknown = { lifetime: { daysWithData: 1 } }) => ({
    complete: true, savings, cache: { version: 1, cycles: {} }, computed: 1, cached: 0, total: 1, finishMs: 1,
});

beforeEach(() => {
    vi.resetAllMocks();
    digestRows = [{ month: '2026-11', digest: 'm-2026-11' }];
    mocks.query.mockImplementation(answer(history));
    mocks.layout.mockResolvedValue(null);
    mocks.timeline.mockResolvedValue(timeline);
    mocks.claim.mockResolvedValue(claim);
    mocks.readDays.mockResolvedValue([{ dayStart, status: 'open', fetchedAt: now, expectedSlots: 288, samples: [{}] }]);
    mocks.savings.mockResolvedValue(savingsDone());
    mocks.savingsCycles.mockResolvedValue(null);
    mocks.weather.mockResolvedValue({
        weather: { location: '30.00|-97.00|America/Chicago', from: '2025-01-01', through: '2026-11-22', rainDays: [], snowDays: [] },
        requests: 0,
        complete: true,
    });
    mocks.healthYear.mockImplementation(async ({ year }: { year: number }) => ({ year: { year }, clippedInputs: undefined }));
    mocks.healthFinish.mockResolvedValue({ source: 'detected', findings: [], trend: { years: [], months: [], hasEnoughHistoryForTrend: false } });
    mocks.finish.mockResolvedValue(true);
    mocks.recordMonths.mockResolvedValue(undefined);
    mocks.hasMonth.mockResolvedValue(false);
    mocks.yearInput.mockImplementation((year: number) => ({ year }));
    mocks.finishInput.mockImplementation((years: unknown[]) => ({ years }));
});

it('discards a computation when a history backfill changes the revision during refresh', async () => {
    let inputs = 0;
    mocks.query.mockImplementation(async (sql: string) => {
        if (sql.includes('to_char(')) return { rows: digestRows };
        return { rows: [++inputs === 1 ? history : { ...history, revision: 'history-2' }] };
    });
    await refreshNextSolarAnalysis(now);
    expect(mocks.savings).toHaveBeenCalledOnce();
    // The snapshot is dropped; the caches, keyed by what was read, are kept.
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(claim, 60, expect.objectContaining({
        savingsCycles: { version: 1, cycles: {} },
    }));
    expect(mocks.finish.mock.calls[0][2]).not.toHaveProperty('result');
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

it.each([
    ['finished', 'complete'], ['finished-unverified', 'partial'], ['no-tokens', 'reconnect'], ['partial', 'loading'],
])('publishes the history coverage for a %s backfill', async (outcome, coverage) => {
    const input = { ...history, backfill_outcome: outcome };
    mocks.query.mockImplementation(answer(input));
    await refreshNextSolarAnalysis(now);
    expect(mocks.finish).toHaveBeenCalledWith(claim, 3600, expect.objectContaining({
        result: expect.objectContaining({ historyCoverage: coverage }),
    }));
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
    mocks.query.mockImplementation(answer({ ...history, first: day2024, days: 3 }));
    digestRows = [
        { month: '2024-06', digest: 'a' }, { month: '2025-06', digest: 'b' }, { month: '2026-06', digest: 'c' },
    ];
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
        // 2024 took 25 s last time; that estimate no longer matters because it is cached.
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
    mocks.savings.mockImplementation(savingsReading());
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
    mocks.savings.mockImplementation(savingsReading());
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
    expect(refresh?.[1]).toMatchObject({
        readR2Requests: 3, readR2Days: 1090, readR2Ms: 12, yearReaderLoads: 1, yearFileLoads: 0,
        savingsCyclesComputed: 1, savingsCyclesTotal: 1,
    });
    expect(refresh?.[1]).not.toHaveProperty('readCacheHits');
    info.mockRestore();
});

it('checkpoints without publishing when Savings runs out of budget', async () => {
    mocks.savings.mockResolvedValue({ complete: false, cache: { version: 1, cycles: { '1': {} } }, computed: 3, cached: 2, total: 9 });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await refreshNextSolarAnalysis(now);
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(claim, 10, expect.objectContaining({
        savingsCycles: { version: 1, cycles: { '1': {} } },
    }));
    const update = mocks.finish.mock.calls[0][2];
    expect(update.result).toBeUndefined();
    expect(update.revision).toBeUndefined();
    const checkpoint = info.mock.calls.find(([event]) => event === 'solar-analysis.checkpoint');
    expect(checkpoint?.[1]).toMatchObject({ savingsCyclesComputed: 3, savingsCyclesCached: 2, savingsCyclesTotal: 9 });
    info.mockRestore();
});

it('leaves Savings for the next run while Solar Health is checkpointed', async () => {
    mocks.layout.mockResolvedValue(layout);
    digestRows = [{ month: '2025-06', digest: 'b' }, { month: '2026-06', digest: 'c' }];
    let fakeNow = 0;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    mocks.healthYear.mockImplementation(async ({ year }: { year: number }) => {
        fakeNow += 26_000;
        return { year: { year }, clippedInputs: undefined };
    });
    try {
        await refreshNextSolarAnalysis(now);
    } finally {
        perfSpy.mockRestore();
    }
    expect(mocks.savings).not.toHaveBeenCalled();
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(claim, 10, expect.objectContaining({ healthYears: expect.anything() }));
    expect(mocks.finish.mock.calls[0][2].savingsCycles).toBeUndefined();
});

it('resumes after a Solar Health year without usable history', async () => {
    mocks.layout.mockResolvedValue(layout);
    digestRows = [{ month: '2025-06', digest: 'b' }, { month: '2026-06', digest: 'c' }];
    let fakeNow = 0;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    mocks.healthYear.mockImplementation(async ({ year }: { year: number }) => {
        if (year === 2025) {
            fakeNow += 25_000;
            throw new PWUsageCoreWasmError('solar_health_evaluate_year', 1, 'no_history', 'No usable solar history');
        }
        return { year: { year } };
    });
    try {
        await refreshNextSolarAnalysis(now);
        const checkpoint = mocks.finish.mock.calls[0][2];
        expect(checkpoint.result).toBeUndefined();

        fakeNow = 0;
        mocks.healthYear.mockClear();
        mocks.finish.mockClear();
        mocks.claim.mockResolvedValue({ ...claim, health_years: checkpoint.healthYears });
        await refreshNextSolarAnalysis(now);

        expect(mocks.healthYear.mock.calls.map(([input]) => input.year)).toEqual([2026]);
        expect(mocks.healthFinish).toHaveBeenCalledExactlyOnceWith({ years: [{ year: { year: 2026 } }] });
        expect(mocks.finish.mock.calls[0][2].result).toBeDefined();
    } finally {
        perfSpy.mockRestore();
    }
});

it('passes the month digests, first day and saved cycles to Savings', async () => {
    mocks.savingsCycles.mockResolvedValue({ version: 1, cycles: { x: {} } });
    await refreshNextSolarAnalysis(now);
    const params = mocks.savings.mock.calls[0][0];
    expect(params.first).toEqual(dayStart);
    expect(params.billingDay).toBe(11);
    expect(params.digests).toEqual(new Map([['2026-11', 'm-2026-11']]));
    expect(params.cache).toEqual({ version: 1, cycles: { x: {} } });
});

describe('Solar Health covers completed months only', () => {
    const oct = new Date('2026-10-15T05:00:00Z');
    const nov = new Date('2026-11-15T06:00:00Z');
    const novStart = new Date('2026-11-01T05:00:00Z');
    const trend = { years: [], months: [{ year: 2026, month: 10, factor: 0.97, clearDays: 9 }], hasEnoughHistoryForTrend: true };
    beforeEach(() => {
        mocks.layout.mockResolvedValue(layout);
        mocks.query.mockImplementation(answer({ ...history, first: oct, days: 2 }));
        digestRows = [{ month: '2026-10', digest: 'oct' }, { month: '2026-11', digest: 'nov-1' }];
        mocks.readDays.mockResolvedValue([
            { dayStart: oct, status: 'complete', fetchedAt: oct, expectedSlots: 288, samples: [{}] },
            { dayStart: nov, status: 'open', fetchedAt: now, expectedSlots: 288, samples: [{}] },
        ]);
        mocks.healthFinish.mockResolvedValue({
            source: 'detected', findings: [], score: { scoreVsNew: 0.95, comparedMonths: 10, ratedEfficiency: 0.2, bandPercent: 3, isProvisional: false, perDirection: [] },
            trend: { ...trend, agingPercentPerYear: 0.4 },
        });
    });

    it('leaves the current month out of Solar Health and finishes it as of the month start', async () => {
        await refreshNextSolarAnalysis(now);
        const [year, days] = mocks.yearInput.mock.calls[0] as [number, { dayStart: number }[]];
        expect(year).toBe(2026);
        expect(days.map(day => day.dayStart)).toEqual([+oct / 1000]);
        expect(mocks.finishInput.mock.calls[0][3]).toEqual(novStart);
    });

    it('reuses the year until a month completes, however often the current month changes', async () => {
        await refreshNextSolarAnalysis(now);
        const first = mocks.finish.mock.calls[0][2];
        mocks.claim.mockResolvedValue({ ...claim, revision: 'older', health_years: first.healthYears });
        digestRows = [{ month: '2026-10', digest: 'oct' }, { month: '2026-11', digest: 'nov-2' }];
        mocks.healthYear.mockClear();
        await refreshNextSolarAnalysis(now);
        expect(mocks.healthYear).not.toHaveBeenCalled();
        expect(mocks.healthFinish).toHaveBeenCalledTimes(2);
        // Savings still follows the current month.
        expect(mocks.savings.mock.calls[1][0].digests.get('2026-11')).toBe('nov-2');
    });

    it('records the monthly results when a year was computed, with the score as of the latest month', async () => {
        await refreshNextSolarAnalysis(now);
        expect(mocks.recordMonths).toHaveBeenCalledExactlyOnceWith('site-1', trend.months, {
            year: 2026, month: 10, scoreVsNew: 0.95, agingPercentPerYear: 0.4,
        });
        const first = mocks.finish.mock.calls[0][2];
        mocks.claim.mockResolvedValue({ ...claim, revision: 'older', health_years: first.healthYears });
        mocks.recordMonths.mockClear();
        mocks.hasMonth.mockResolvedValue(true);
        await refreshNextSolarAnalysis(now);
        expect(mocks.hasMonth).toHaveBeenCalledWith('site-1', 2026, 10);
        expect(mocks.recordMonths).not.toHaveBeenCalled();
    });

    it('records the months when the year was computed by an earlier, checkpointed refresh', async () => {
        mocks.savings.mockResolvedValueOnce({ complete: false, cache: null, computed: 0, cached: 0, total: 1 });
        await refreshNextSolarAnalysis(now);
        expect(mocks.recordMonths).not.toHaveBeenCalled();
        const checkpoint = mocks.finish.mock.calls[0][2];
        mocks.claim.mockResolvedValue({ ...claim, revision: 'older', health_years: checkpoint.healthYears });
        mocks.healthYear.mockClear();
        await refreshNextSolarAnalysis(now);
        expect(mocks.healthYear).not.toHaveBeenCalled();
        expect(mocks.recordMonths).toHaveBeenCalledExactlyOnceWith('site-1', trend.months, {
            year: 2026, month: 10, scoreVsNew: 0.95, agingPercentPerYear: 0.4,
        });
    });

    it('has no Solar Health in a site\'s first month', async () => {
        mocks.query.mockImplementation(answer({ ...history, first: nov, days: 1 }));
        digestRows = [{ month: '2026-11', digest: 'nov-1' }];
        await refreshNextSolarAnalysis(now);
        expect(mocks.healthYear).not.toHaveBeenCalled();
        expect(mocks.finish).toHaveBeenCalledWith(claim, 3600, expect.objectContaining({
            result: expect.objectContaining({ solarHealth: null, solarHealthUnavailable: 'no_history' }),
        }));
    });
});
