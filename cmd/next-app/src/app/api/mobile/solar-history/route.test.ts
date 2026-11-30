import { Temporal } from '@js-temporal/polyfill';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { verifyAccessMock, siteMock, readDaysMock, boundaryMock, clientMock, ensureMock, planMissingMock, emptyDaysMock } = vi.hoisted(() => ({
    verifyAccessMock: vi.fn(), siteMock: vi.fn(), readDaysMock: vi.fn(),
    boundaryMock: vi.fn(), clientMock: vi.fn(), ensureMock: vi.fn(), planMissingMock: vi.fn(), emptyDaysMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verifyAccessMock }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = siteMock; getHistoryBackfillFrom = boundaryMock; } }));
vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/lib/prototypes/compact-history-store', () => ({ CompactHistoryStore: class { getEmptyDays = emptyDaysMock; } }));
// The month-splitting cache is covered by settled-solar-archive-cache.test.ts; here it forwards one read.
vi.mock('@/lib/settled-solar-archive-cache', () => ({
    readEnergyDaysWithSettledCache: (p: { siteId: string; from: Date; end: Date; changedSince: Date | null; limit: number }) =>
        readDaysMock(p.siteId, p.from, p.end, p.changedSince, p.limit),
}));
vi.mock('@/lib/tesla-client-factory', () => ({ createTeslaClientForSite: clientMock }));
vi.mock('@/lib/importer', () => ({ Importer: class { ensureDataForRange = ensureMock; }, planMissingWindows: planMissingMock }));

import { TeslaRateLimitError } from '@/lib/tesla-client';
import { TeslaConnectionRequiredError, TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';
import { POST } from './route';

const URL_BASE = 'https://example.test/api/mobile/solar-history';
const TZ = 'America/Chicago';
const NO_STORE = 'private, no-store, max-age=0';

/** Site-local midnight of a calendar day, as a UTC instant. */
const midnight = (date: string) => new Date(Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: TZ }).toInstant().epochMilliseconds);
type FlowSample = { timestamp: Date; solarWh: number; loadWh: number; gridWh: number; batteryWh: number; batterySoc: number | null };
const sample = (timestamp: Date, solarWh: number, flows: Partial<Omit<FlowSample, 'timestamp' | 'solarWh'>> = {}): FlowSample => ({
    timestamp, solarWh, loadWh: 0, gridWh: 0, batteryWh: 0, batterySoc: null, ...flows,
});
const dayRow = (dayStart: Date, samples: FlowSample[] = [], overrides: Record<string, unknown> = {}) => ({
    dayStart, status: 'complete', fetchedAt: new Date('2026-10-27T12:00:00Z'), expectedSlots: 288, samples, ...overrides,
});

describe('mobile solar history fill', () => {
    const fill = (body: unknown) => POST(new Request(URL_BASE, {
        method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }));
    const valid = { siteId: 'site-a', from: '2026-10-24', days: 3 };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.setSystemTime(new Date('2026-10-27T18:30:00.000Z'));
        verifyAccessMock.mockResolvedValue(true);
        siteMock.mockResolvedValue({ id: 'site-a', timezone: TZ, installed: new Date('2024-03-10T17:00:00Z') });
        boundaryMock.mockResolvedValue(null);
        clientMock.mockResolvedValue({});
        ensureMock.mockReset();
        ensureMock.mockResolvedValue({ complete: true, rows: [], processedWindows: 3, totalWindows: 3 });
        planMissingMock.mockReset();
        planMissingMock.mockResolvedValue([{ start: midnight('2026-10-24'), end: midnight('2026-10-25') }]);
        readDaysMock.mockReset();
        readDaysMock.mockResolvedValue([]);
        emptyDaysMock.mockReset();
        emptyDaysMock.mockResolvedValue([]);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    it.each([
        ['malformed JSON', '{'],
        ['a missing siteId', { from: '2026-10-24', days: 1 }],
        ['an impossible date', { siteId: 'site-a', from: '2026-02-30', days: 1 }],
        ['zero days', { ...valid, days: 0 }],
        ['more than ninety-two days', { ...valid, from: '2026-07-26', days: 93 }],
        ['fractional days', { ...valid, days: 1.5 }],
        ['a range reaching today', { ...valid, from: '2026-10-25' }],
    ])('rejects %s without importing', async (_label, body) => {
        const res = await fill(body);
        expect(res.status).toBe(400);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(ensureMock).not.toHaveBeenCalled();
    });

    it('sets no limit on how far back a fill may start; the history start bounds it', async () => {
        expect((await fill({ ...valid, from: '2019-06-01', days: 1 })).status).toBe(200);
        expect(ensureMock).not.toHaveBeenCalled();
        siteMock.mockResolvedValueOnce({ id: 'site-a', timezone: TZ, installed: new Date('2019-01-01T18:00:00Z') });
        expect((await fill({ ...valid, from: '2019-06-01', days: 1 })).status).toBe(200);
        expect(ensureMock.mock.calls[0][1]).toEqual(midnight('2019-06-01'));
    });

    it('requires access to the site', async () => {
        verifyAccessMock.mockResolvedValueOnce(false);
        expect((await fill(valid)).status).toBe(401);
        expect(ensureMock).not.toHaveBeenCalled();
    });

    it('fills history for every user with site access', async () => {
        const response = await fill(valid);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ version: 1, enabled: true, timeZone: TZ });
        expect(ensureMock).toHaveBeenCalledOnce();
    });

    it('fills the site-local slice with a short budget, then returns its stored days', async () => {
        const start = midnight('2026-10-24');
        readDaysMock.mockResolvedValueOnce([dayRow(start, [sample(start, 5)])]);
        const res = await fill(valid);
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(clientMock).toHaveBeenCalledWith('site-a', { rateLimit: 'surface' });
        expect(ensureMock).toHaveBeenCalledWith('site-a', start, midnight('2026-10-27'), undefined, { maxWindows: 3, maxTimeMs: 15000 });
        expect(readDaysMock).toHaveBeenCalledWith('site-a', start, midnight('2026-10-27'), null, 3);
        const body = await res.json();
        expect(body).toMatchObject({ version: 1, enabled: true, timeZone: TZ, status: 'complete', historyStart: '2024-03-10' });
        expect(body.days.map((d: { day: string }) => d.day)).toEqual(['2026-10-24']);
        expect(body.days[0].solarWh[0]).toBe(5);
    });

    it('reports a partial run and a busy lock as their own statuses', async () => {
        ensureMock.mockResolvedValueOnce({ complete: false, rows: [], processedWindows: 1, totalWindows: 3 });
        expect(await (await fill(valid)).json()).toMatchObject({ status: 'partial' });
        ensureMock.mockResolvedValueOnce({ complete: false, rows: [], processedWindows: 0, totalWindows: 0 });
        expect(await (await fill(valid)).json()).toMatchObject({ status: 'busy' });
    });

    it('answers a slice before the history start as complete without calling Tesla', async () => {
        boundaryMock.mockResolvedValueOnce(midnight('2026-10-27'));
        const body = await (await fill(valid)).json();
        expect(body).toMatchObject({ status: 'complete', historyStart: '2026-10-27', days: [] });
        expect(planMissingMock).not.toHaveBeenCalled();
        expect(clientMock).not.toHaveBeenCalled();
        expect(ensureMock).not.toHaveBeenCalled();
    });

    it('skips Tesla and the import lock when all requested days are already stored, up to 92 days', async () => {
        planMissingMock.mockResolvedValueOnce([]);
        const start = midnight('2026-07-27');
        readDaysMock.mockResolvedValueOnce([dayRow(start, [sample(start, 5)])]);
        const res = await fill({ siteId: 'site-a', from: '2026-07-27', days: 92 });
        expect(res.status).toBe(200);
        expect(planMissingMock).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'site-a' }), start, midnight('2026-10-27'),
        );
        expect(clientMock).not.toHaveBeenCalled();
        expect(ensureMock).not.toHaveBeenCalled();
        expect(readDaysMock).toHaveBeenCalledWith('site-a', start, midnight('2026-10-27'), null, 92);
        expect(await res.json()).toMatchObject({ status: 'complete' });
    });

    it('clips the import at the history start but reads the whole slice', async () => {
        boundaryMock.mockResolvedValueOnce(midnight('2026-10-25'));
        await fill(valid);
        expect(ensureMock.mock.calls[0][1]).toEqual(midnight('2026-10-25'));
        expect(readDaysMock.mock.calls[0][1]).toEqual(midnight('2026-10-24'));
    });

    it('asks for a Tesla reconnect when the account has no usable connection', async () => {
        clientMock.mockResolvedValueOnce(null);
        const res = await fill(valid);
        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ code: 'TESLA_CONNECTION_REQUIRED' });
        ensureMock.mockRejectedValueOnce(new TeslaConnectionRequiredError());
        expect((await fill(valid)).status).toBe(409);
    });

    it('returns 529 with Tesla\'s Retry-After when Tesla throttles, even after partial writes', async () => {
        ensureMock.mockRejectedValueOnce(new TeslaRateLimitError(new Date('2026-10-27T19:30:00.000Z'), 'header'));
        const res = await fill(valid);
        expect(res.status).toBe(529);
        expect(res.headers.get('Retry-After')).toBe('3600');
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(await res.json()).toEqual({ error: 'Tesla is limiting requests', code: 'TESLA_RATE_LIMITED',
            retryAt: '2026-10-27T19:30:00.000Z', retryAfterSource: 'header' });
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('rounds a sub-second Retry-After up and keeps a fallback labelled', async () => {
        ensureMock.mockRejectedValueOnce(new TeslaRateLimitError(new Date(Date.now() + 1500), 'fallback'));
        const res = await fill(valid);
        expect(res.headers.get('Retry-After')).toBe('2');
        expect(await res.json()).toMatchObject({ retryAfterSource: 'fallback' });
    });

    it('returns 503 with Retry-After while a token refresh backs off', async () => {
        ensureMock.mockRejectedValueOnce(new TeslaRefreshBackoffError(Date.now() + 120_000));
        const res = await fill(valid);
        expect(res.status).toBe(503);
        expect(res.headers.get('Retry-After')).toBe('120');
        expect(await res.json()).toMatchObject({ code: 'TESLA_REFRESH_BACKOFF' });
    });

    it('returns 500 on any other failure', async () => {
        ensureMock.mockRejectedValueOnce(new Error('Tesla API Error: 500'));
        expect((await fill(valid)).status).toBe(500);
    });

    it('POST fill returns flows for filled days', async () => {
        const start = midnight('2026-10-24');
        readDaysMock.mockResolvedValueOnce([dayRow(start, [
            sample(start, 5, { loadWh: 150.25, gridWh: 120.5, batteryWh: -25.25, batterySoc: 65.4 }),
        ])]);
        const res = await fill(valid);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.days[0].loadWh[0]).toBe(150.25);
        expect(body.days[0].gridWh[0]).toBe(120.5);
        expect(body.days[0].batteryWh[0]).toBe(-25.25);
        expect(body.days[0].batterySoc[0]).toBe(65.4);
        expect(body.days[0].loadWh[1]).toBeNull();
        expect(body.days[0]).toMatchObject({ final: true, totals: { solarWh: 5, loadWh: 150.3, importWh: 120.5, exportWh: 0, chargeWh: 0, dischargeWh: 25.3 } });
    });
});
