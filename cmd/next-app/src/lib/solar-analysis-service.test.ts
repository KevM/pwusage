import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(), timeline: vi.fn(), layout: vi.fn(), readDays: vi.fn(),
    claim: vi.fn(), finish: vi.fn(), savings: vi.fn(),
}));
vi.mock('./db', () => ({ pool: { query: mocks.query } }));
vi.mock('./tariff-timeline-repo', () => ({ TariffTimelineRepo: class { getTimeline = mocks.timeline; } }));
vi.mock('./solar-layout-repo', () => ({ SolarLayoutRepo: class { getBySiteId = mocks.layout; } }));
vi.mock('./settled-solar-archive-cache', () => ({ readEnergyDaysWithSettledCache: mocks.readDays }));
vi.mock('./solar-analysis-repo', () => ({ claimSolarAnalysis: mocks.claim, finishSolarAnalysis: mocks.finish }));
vi.mock('./savings-wasm', () => ({ makeSavingsWasmInput: vi.fn(), evaluateSavingsWasm: mocks.savings }));

import { refreshNextSolarAnalysis } from './solar-analysis-service';

const now = new Date('2026-11-29T22:10:00Z');
const dayStart = new Date('2026-11-29T06:00:00Z');
const history = { billing_start_day: 11, first: dayStart, last: dayStart, revision: 'history-1', days: 1 };
const timeline = {
    timezone: 'America/Chicago', currency: 'USD', periods: [{}], referencePeriods: [{}],
    battery: null, systemCosts: { siteInstalled: '2026-01-01' }, holidayDates: [], reattribution: null,
};
const claim = { site_id: 'site-1', lease_until: now, revision: null, result: null, weather: null };

beforeEach(() => {
    vi.resetAllMocks();
    mocks.query.mockResolvedValue({ rows: [history] });
    mocks.layout.mockResolvedValue(null);
    mocks.timeline.mockResolvedValue(timeline);
    mocks.claim.mockResolvedValue(claim);
    mocks.readDays.mockResolvedValue([{ dayStart, samples: [{}] }]);
    mocks.savings.mockResolvedValue({ lifetime: { daysWithData: 1 } });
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
    const cachedClaim = { ...claim, revision: update.revision, result: update.result };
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
