import { Temporal } from '@js-temporal/polyfill';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { verifyAccessMock, siteMock, readDaysMock, emptyDaysMock, versionsMock, boundaryMock, clientMock, ensureMock, planMissingMock } = vi.hoisted(() => ({
    verifyAccessMock: vi.fn(), siteMock: vi.fn(), readDaysMock: vi.fn(), emptyDaysMock: vi.fn(), versionsMock: vi.fn(),
    boundaryMock: vi.fn(), clientMock: vi.fn(), ensureMock: vi.fn(), planMissingMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verifyAccessMock }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = siteMock; getHistoryBackfillFrom = boundaryMock; } }));
vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/lib/prototypes/compact-history-store', () => ({ CompactHistoryStore: class { getEmptyDays = emptyDaysMock; getDayVersions = versionsMock; } }));
// The month-splitting cache is covered by history-day-reads.test.ts; here it forwards one read.
vi.mock('@/lib/history-day-reads', () => ({
    readEnergyHistoryDays: (p: { siteId: string; from: Date; end: Date; changedSince: Date | null; limit: number }) =>
        readDaysMock(p.siteId, p.from, p.end, p.changedSince, p.limit),
}));
vi.mock('@/lib/tesla-client-factory', () => ({ createTeslaClientForSite: clientMock }));
vi.mock('@/lib/importer', () => ({ Importer: class { ensureDataForRange = ensureMock; }, planMissingWindows: planMissingMock }));

import { TeslaRateLimitError } from '@/lib/tesla-client';
import { TeslaConnectionRequiredError, TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';
import { GET, POST } from './route';

const URL_BASE = 'https://example.test/api/site/site-1/days';
const TZ = 'America/Chicago';
const SLOT_MS = 300000;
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
/** A read that answers like the database: stored rows in [from, end), oldest first, at most `limit`. */
const sparseRead = (starts: Date[]) => (_siteId: string, from: Date, end: Date, _changedSince: Date | null, limit: number) =>
    starts.filter(start => start >= from && start < end).sort((a, b) => +a - +b).slice(0, limit).map(start => dayRow(start));
const get = (query: string, headers: Record<string, string> = {}) =>
    GET(new Request(`${URL_BASE}?${query}`, { headers }), { params: Promise.resolve({ id: 'site-1' }) });
type Row = ReturnType<typeof dayRow>;
/** The cheap per-day metadata the route versions a response by, matching `rows`. */
const versionsOf = (rows: Row[], settledEmpty: Date[] = []) => rows.map(row => ({
    dayStart: row.dayStart, status: row.status, fetchedAt: row.fetchedAt, expectedSlots: row.expectedSlots,
    revision: `rev-${+row.dayStart}`, payloadChecksum: row.status === 'empty' ? null : `sum-${+row.dayStart}`,
    settledEmpty: settledEmpty.some(start => +start === +row.dayStart),
}));
/** Stores `rows`: the payload read and the version read agree. */
const store = (rows: Row[], settledEmpty: Date[] = []) => {
    readDaysMock.mockResolvedValue(rows);
    versionsMock.mockResolvedValue(versionsOf(rows, settledEmpty));
};

describe('site day records', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // 2026-10-27 13:30 in Chicago.
        vi.setSystemTime(new Date('2026-10-27T18:30:00.000Z'));
        verifyAccessMock.mockResolvedValue(true);
        siteMock.mockResolvedValue({ id: 'site-1', timezone: TZ, installed: new Date('2024-03-10T17:00:00Z') });
        boundaryMock.mockResolvedValue(null);
        readDaysMock.mockReset();
        readDaysMock.mockResolvedValue([]);
        emptyDaysMock.mockReset();
        emptyDaysMock.mockResolvedValue([]);
        versionsMock.mockReset();
        versionsMock.mockResolvedValue([]);
    });

    it.each(['2026-10', '2026-1-05', '2026-02-30', '2026-10-20T00:00', 'yesterday'])('rejects from=%s', async from => {
        const res = await get(`from=${from}`);
        expect(res.status).toBe(400);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it.each(['yesterday', '2026-13-01T00:00:00Z', '2026-10-20'])('rejects changedSince=%s', async changedSince => {
        expect((await get(`from=2026-10-20&changedSince=${changedSince}`)).status).toBe(400);
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('rejects a malformed to', async () => {
        const res = await get('from=2026-10-01&to=2026-13-01');
        expect(res.status).toBe(400);
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('rejects to before from', async () => {
        const res = await get('from=2026-10-05&to=2026-10-03');
        expect(res.status).toBe(400);
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('rejects to without from', async () => {
        const res = await get('to=2026-10-03');
        expect(res.status).toBe(400);
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('requires access to the site', async () => {
        verifyAccessMock.mockResolvedValueOnce(false);
        const res = await get('from=2026-10-20');
        expect(res.status).toBe(401);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('returns 404 for a missing site', async () => {
        siteMock.mockResolvedValueOnce(null);
        expect((await get('from=2026-10-20')).status).toBe(404);
    });

    it('returns 500 when the read fails', async () => {
        readDaysMock.mockRejectedValueOnce(new Error('db down'));
        const res = await get('from=2026-10-20');
        expect(res.status).toBe(500);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
    });

    it('reads today only when no query is given', async () => {
        const res = await get('');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ version: 1, timeZone: TZ, historyStart: '2024-03-10', nextFrom: null, days: [
            expect.objectContaining({ day: '2026-10-27', status: 'missing' }),
        ] });
        expect(body).not.toHaveProperty('enabled');
        expect(readDaysMock).toHaveBeenCalledWith('site-1', midnight('2026-10-27'), midnight('2026-10-28'), null, 92);
    });

    it('bounds the range inclusively by to', async () => {
        const body = await (await get('from=2026-10-01&to=2026-10-03')).json();
        expect(readDaysMock).toHaveBeenCalledWith('site-1', midnight('2026-10-01'), midnight('2026-10-04'), null, 92);
        expect(body.days.map((d: { day: string }) => d.day)).toEqual(['2026-10-01', '2026-10-02', '2026-10-03']);
    });

    it('clamps a to after today to today', async () => {
        const body = await (await get('from=2026-10-25&to=2026-12-31')).json();
        expect(readDaysMock).toHaveBeenCalledWith('site-1', midnight('2026-10-25'), midnight('2026-10-28'), null, 92);
        expect(body.days.map((d: { day: string }) => d.day)).toEqual(['2026-10-25', '2026-10-26', '2026-10-27']);
    });

    it('reads the site-local window from the day through today, with one row beyond the page and the changedSince watermark', async () => {
        const changedSince = '2026-10-26T00:00:00.000Z';
        const res = await get(`from=2026-10-20&changedSince=${changedSince}`);
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(await res.json()).toEqual({ version: 1, timeZone: TZ, days: [], nextFrom: null });
        expect(readDaysMock).toHaveBeenCalledWith('site-1', midnight('2026-10-20'), midnight('2026-10-28'), new Date(changedSince), 93);
        expect(midnight('2026-10-20').toISOString()).toBe('2026-10-20T05:00:00.000Z');
        expect(midnight('2026-10-28').toISOString()).toBe('2026-10-28T05:00:00.000Z');
    });

    it('passes a null watermark when changedSince is absent', async () => {
        await get('from=2026-10-20');
        expect(readDaysMock.mock.calls[0][3]).toBeNull();
    });

    it('answers no days for a from after today, without reading', async () => {
        const res = await get('from=2026-10-28');
        expect(await res.json()).toEqual({ version: 1, timeZone: TZ, historyStart: '2024-03-10', days: [], nextFrom: null });
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('takes today in the site timezone, not UTC', async () => {
        // 2026-10-27 03:00 UTC is still 2026-10-26 in Chicago, so the 27th is in the future.
        vi.setSystemTime(new Date('2026-10-27T03:00:00.000Z'));
        expect(await (await get('from=2026-10-27')).json()).toMatchObject({ days: [], nextFrom: null });
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('serves any date in the past, so a new phone can read the full history', async () => {
        for (const from of ['2025-09-22', '2025-09-21', '2018-03-01']) {
            readDaysMock.mockClear();
            const res = await get(`from=${from}&changedSince=2018-01-01T00:00:00Z`);
            expect(res.status).toBe(200);
            expect(readDaysMock.mock.calls[0][1]).toEqual(midnight(from));
        }
    });

    it('maps each day to its site-local date, slots, fetch state, totals and final', async () => {
        const start = midnight('2026-10-20');
        readDaysMock.mockResolvedValueOnce([dayRow(start, [
            sample(start, 12.345), sample(new Date(+start + 5 * SLOT_MS), 100), sample(new Date(+start + 2 * SLOT_MS), 12.36),
        ])]);
        const body = await (await get('from=2026-10-20&to=2026-10-20')).json();
        expect(body.days).toHaveLength(1);
        expect(body.days[0]).toEqual({
            day: '2026-10-20', dayStart: '2026-10-20T05:00:00.000Z', status: 'complete', final: true,
            fetchedAt: '2026-10-27T12:00:00.000Z',
            totals: { solarWh: 124.7, loadWh: 0, importWh: 0, exportWh: 0, chargeWh: 0, dischargeWh: 0 },
            solarWh: expect.any(Array), loadWh: expect.any(Array), gridWh: expect.any(Array), batteryWh: expect.any(Array), batterySoc: expect.any(Array),
        });
        const { solarWh } = body.days[0];
        expect(solarWh).toHaveLength(288);
        expect(solarWh[0]).toBe(12.3);
        expect(solarWh[2]).toBe(12.4);
        expect(solarWh[5]).toBe(100);
        expect(solarWh[1]).toBeNull();
        expect(solarWh[287]).toBeNull();
    });

    it('answers a spring-forward day with 276 slots, a fall-back day with 300', async () => {
        vi.setSystemTime(new Date('2026-11-02T12:00:00Z'));
        const fall = midnight('2026-11-01');
        readDaysMock.mockResolvedValueOnce([dayRow(fall, [sample(new Date(+fall + 299 * SLOT_MS), 7)], { expectedSlots: 300 })]);
        const body = await (await get('from=2026-11-01&to=2026-11-01')).json();
        expect(body.days[0].day).toBe('2026-11-01');
        expect(body.days[0].solarWh).toHaveLength(300);
        expect(body.days[0].solarWh[299]).toBe(7);
        expect(body.days[0].solarWh.slice(0, 299).every((slot: number | null) => slot === null)).toBe(true);

        const spring = midnight('2026-03-08');
        readDaysMock.mockResolvedValueOnce([dayRow(spring, [], { expectedSlots: 276, status: 'empty' })]);
        const springBody = await (await get('from=2026-03-08&to=2026-03-08')).json();
        expect(springBody.days[0].solarWh).toHaveLength(276);
    });

    it('drops off-grid samples and anything outside the day', async () => {
        const start = midnight('2026-10-20');
        readDaysMock.mockResolvedValueOnce([dayRow(start, [
            sample(new Date(+start + SLOT_MS + 1000), 50), sample(new Date(+start - SLOT_MS), 60), sample(new Date(+start + 288 * SLOT_MS), 70),
        ])]);
        const { solarWh } = (await (await get('from=2026-10-20&to=2026-10-20')).json()).days[0];
        expect(solarWh.every((slot: number | null) => slot === null)).toBe(true);
    });

    it('answers an empty day with all slots null and no samples', async () => {
        const start = midnight('2026-10-20');
        readDaysMock.mockResolvedValueOnce([dayRow(start, [], { status: 'empty', fetchedAt: null })]);
        const { days } = await (await get('from=2026-10-20&to=2026-10-20')).json();
        expect(days[0]).toMatchObject({ status: 'empty', fetchedAt: null, final: false });
        expect(days[0].solarWh).toEqual(Array(288).fill(null));
    });

    it('pages 92 calendar days at a time, with nextFrom on the day after the window', async () => {
        vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
        const firstPage = Array.from({ length: 92 }, (_, i) => dayRow(midnight(Temporal.PlainDate.from('2026-10-01').add({ days: i }).toString())));
        readDaysMock.mockResolvedValueOnce(firstPage);
        const first = await (await get('from=2026-10-01')).json();
        expect(readDaysMock.mock.calls[0][2]).toEqual(midnight('2027-01-01'));
        expect(readDaysMock.mock.calls[0][4]).toBe(92);
        expect(first.days).toHaveLength(92);
        expect(first.days.at(0).day).toBe('2026-10-01');
        expect(first.days.at(-1).day).toBe('2026-12-31');
        expect(first.nextFrom).toBe('2027-01-01');

        readDaysMock.mockResolvedValueOnce([dayRow(midnight('2027-01-01'))]);
        const second = await (await get(`from=${first.nextFrom}`)).json();
        expect(second.days.map((d: { day: string }) => d.day)).toEqual(['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05']);
        expect(second.days.map((d: { status: string }) => d.status)).toEqual(['complete', 'missing', 'missing', 'missing', 'missing']);
        expect(second.nextFrom).toBeNull();
        expect(readDaysMock.mock.calls[1][1]).toEqual(midnight('2027-01-01'));
    });

    it('returns nextFrom null when the range ends within the first window', async () => {
        vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
        readDaysMock.mockResolvedValueOnce(Array.from({ length: 92 }, (_, i) => dayRow(midnight(Temporal.PlainDate.from('2026-10-01').add({ days: i }).toString()))));
        const body = await (await get('from=2026-10-01&to=2026-12-31')).json();
        expect(body.days).toHaveLength(92);
        expect(body.nextFrom).toBeNull();
    });

    it('serves a sparse site over a long range in 92-day windows, filling each window', async () => {
        readDaysMock.mockImplementationOnce(sparseRead([midnight('2018-03-05'), midnight('2018-04-20')]));
        const body = await (await get('from=2018-03-01')).json();
        expect(body.days).toHaveLength(92);
        expect(body.days.at(0).day).toBe('2018-03-01');
        expect(body.days.at(-1).day).toBe('2018-05-31');
        expect(body.days.filter((d: { status: string }) => d.status === 'complete').map((d: { day: string }) => d.day)).toEqual(['2018-03-05', '2018-04-20']);
        expect(body.nextFrom).toBe('2018-06-01');
        expect(readDaysMock.mock.calls[0][2]).toEqual(midnight('2018-06-01'));
    });

    it('keeps a gapped window within 92 entries when stored days have gaps', async () => {
        vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
        // Every other day stored from 2026-10-01: 92 stored rows span 184 calendar days.
        const stored = Array.from({ length: 200 }, (_, i) => dayRow(midnight(Temporal.PlainDate.from('2026-10-01').add({ days: i * 2 }).toString())));
        readDaysMock.mockImplementationOnce(sparseRead(stored.map(row => row.dayStart)));
        const body = await (await get('from=2026-10-01')).json();
        expect(body.days).toHaveLength(92);
        expect(body.days.at(-1).day).toBe('2026-12-31');
        expect(body.days.filter((d: { status: string }) => d.status === 'complete')).toHaveLength(46);
        expect(body.nextFrom).toBe('2027-01-01');
    });

    it('fills missing dates when changedSince is absent', async () => {
        readDaysMock.mockResolvedValueOnce([dayRow(midnight('2026-10-02'))]);
        const body = await (await get('from=2026-10-01&to=2026-10-03')).json();
        expect(body.days.map((d: { day: string }) => d.day)).toEqual(['2026-10-01', '2026-10-02', '2026-10-03']);
        expect(body.days.map((d: { status: string }) => d.status)).toEqual(['missing', 'complete', 'missing']);
    });

    it('answers the history start: the later of the install day and the backfill boundary', async () => {
        boundaryMock.mockResolvedValueOnce(midnight('2024-03-26'));
        const body = await (await get('from=2024-03-20&to=2024-03-21')).json();
        expect(body.historyStart).toBe('2024-03-26');
        expect(body.days.map((d: { status: string }) => d.status)).toEqual(['missing', 'missing']);
        expect((await (await get('from=2024-03-20&to=2024-03-21')).json()).historyStart).toBe('2024-03-10');
    });

    it('never adds missing days with changedSince', async () => {
        readDaysMock.mockResolvedValueOnce([]);
        const body = await (await get('from=2026-10-01&to=2026-10-03&changedSince=2026-10-02T00:00:00Z')).json();
        expect(body.days).toEqual([]);
    });

    it('syncs a long range with changedSince in one response when few days changed', async () => {
        vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
        readDaysMock.mockImplementationOnce(sparseRead([midnight('2026-01-10'), midnight('2026-06-01'), midnight('2026-12-30')]));
        const body = await (await get('from=2025-12-01&changedSince=2026-01-01T00:00:00Z')).json();
        expect(readDaysMock).toHaveBeenCalledTimes(1);
        expect(readDaysMock.mock.calls[0][2]).toEqual(midnight('2027-01-06'));
        expect(body.days.map((d: { day: string }) => d.day)).toEqual(['2026-01-10', '2026-06-01', '2026-12-30']);
        expect(body.nextFrom).toBeNull();
    });

    it('pages changedSince by stored rows, continuing the day after the last returned row', async () => {
        vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
        const starts = Array.from({ length: 93 }, (_, i) => midnight(Temporal.PlainDate.from('2026-01-01').add({ days: i * 2 }).toString()));
        readDaysMock.mockImplementationOnce(sparseRead(starts));
        const body = await (await get('from=2025-12-01&changedSince=2025-12-01T00:00:00Z')).json();
        expect(body.days).toHaveLength(92);
        expect(body.days.some((d: { status: string }) => d.status === 'missing')).toBe(false);
        expect(body.days.at(-1).day).toBe('2026-07-02');
        expect(body.nextFrom).toBe('2026-07-03');
    });

    it('missing days stop at the window', async () => {
        vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
        const stored = Array.from({ length: 92 }, (_, i) => dayRow(midnight(Temporal.PlainDate.from('2026-10-01').add({ days: i }).toString())));
        readDaysMock.mockResolvedValueOnce(stored);
        const body = await (await get('from=2026-10-01')).json();
        expect(body.days).toHaveLength(92);
        expect(body.days.some((d: { status: string }) => d.status === 'missing')).toBe(false);
        expect(body.nextFrom).toBe('2027-01-01');
    });

    it('marks settled empty days final', async () => {
        store([
            dayRow(midnight('2026-10-02'), [], { status: 'empty', fetchedAt: null }),
            dayRow(midnight('2026-10-03'), [], { status: 'empty', fetchedAt: null }),
            dayRow(midnight('2026-10-04'), [], { status: 'open' }),
        ], [midnight('2026-10-02')]);
        const body = await (await get('from=2026-10-02&to=2026-10-04')).json();
        expect(versionsMock).toHaveBeenCalledWith('site-1', midnight('2026-10-02'), midnight('2026-10-05'), expect.any(Date));
        expect(body.days.map((d: { final: boolean }) => d.final)).toEqual([true, false, false]);
    });

    it('marks settled empty days final in a changedSince sync', async () => {
        emptyDaysMock.mockResolvedValueOnce([{ dayStart: midnight('2026-10-02'), fetchedAt: new Date('2026-10-27T12:00:00Z'), settled: true }]);
        readDaysMock.mockResolvedValueOnce([dayRow(midnight('2026-10-02'), [], { status: 'empty', fetchedAt: null })]);
        const body = await (await get('from=2026-10-02&to=2026-10-04&changedSince=2026-10-01T00:00:00Z')).json();
        expect(emptyDaysMock).toHaveBeenCalledWith('site-1', midnight('2026-10-02'), midnight('2026-10-05'), expect.any(Date));
        expect(body.days.map((d: { final: boolean }) => d.final)).toEqual([true]);
    });

    it('GET adds slot-aligned flow series', async () => {
        const start = midnight('2026-10-20');
        readDaysMock.mockResolvedValueOnce([dayRow(start, [
            sample(start, 5.25, { loadWh: 200.126, gridWh: 120.5, batteryWh: -30.334, batterySoc: 80.16 }),
            sample(new Date(+start + SLOT_MS), 10.5, { loadWh: 10.004, gridWh: -40.25, batteryWh: 15.5, batterySoc: null }),
        ])]);
        const day = (await (await get('from=2026-10-20&to=2026-10-20')).json()).days[0];
        expect(day.loadWh).toHaveLength(288);
        expect(day.gridWh).toHaveLength(288);
        expect(day.batteryWh).toHaveLength(288);
        expect(day.batterySoc).toHaveLength(288);
        expect(day.gridWh[0]).toBe(120.5);
        expect(day.gridWh[1]).toBe(-40.25);
        expect(day.loadWh[0]).toBe(200.13);
        expect(day.loadWh[1]).toBe(10);
        expect(day.batteryWh[0]).toBe(-30.33);
        expect(day.batteryWh[1]).toBe(15.5);
        expect(day.batterySoc[0]).toBe(80.2);
        expect(day.batterySoc[1]).toBeNull();
        expect(day.loadWh[2]).toBeNull();
        expect(day.gridWh[2]).toBeNull();
        expect(day.batteryWh[2]).toBeNull();
        expect(day.batterySoc[2]).toBeNull();
        expect(day.totals.importWh).toBe(120.5);
        expect(day.totals.exportWh).toBe(40.3);
    });
});

describe('site day records HTTP caching', () => {
    const FINAL = 'private, max-age=86400';
    const REVALIDATE = 'private, no-cache';
    const finalWeek = () => ['2026-10-01', '2026-10-02', '2026-10-03'].map(day => dayRow(midnight(day)));

    beforeEach(() => {
        vi.clearAllMocks();
        vi.setSystemTime(new Date('2026-10-27T18:30:00.000Z'));
        verifyAccessMock.mockResolvedValue(true);
        siteMock.mockResolvedValue({ id: 'site-1', timezone: TZ, installed: new Date('2024-03-10T17:00:00Z') });
        boundaryMock.mockResolvedValue(null);
        readDaysMock.mockReset();
        versionsMock.mockReset();
        emptyDaysMock.mockReset();
        emptyDaysMock.mockResolvedValue([]);
    });

    it('lets the browser keep an all-final past range for a day, with a strong ETag and per-cookie variance', async () => {
        store(finalWeek());
        const res = await get('from=2026-10-01&to=2026-10-03');
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe(FINAL);
        expect(res.headers.get('ETag')).toMatch(/^"[A-Za-z0-9_-]+"$/);
        expect(res.headers.get('Vary')).toContain('Cookie');
    });

    it('keeps the ETag for the same data and changes it when a day is rewritten', async () => {
        store(finalWeek());
        const first = (await get('from=2026-10-01&to=2026-10-03')).headers.get('ETag');
        expect((await get('from=2026-10-01&to=2026-10-03')).headers.get('ETag')).toBe(first);
        const versions = versionsOf(finalWeek());
        versionsMock.mockResolvedValue([versions[0], { ...versions[1], revision: 'healed', payloadChecksum: 'healed' }, versions[2]]);
        expect((await get('from=2026-10-01&to=2026-10-03')).headers.get('ETag')).not.toBe(first);
    });

    it('answers a matching If-None-Match with 304 without reading payloads', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        store(finalWeek());
        const etag = (await get('from=2026-10-01&to=2026-10-03')).headers.get('ETag') as string;
        readDaysMock.mockClear();
        info.mockClear();
        const res = await get('from=2026-10-01&to=2026-10-03', { 'If-None-Match': etag });
        expect(res.status).toBe(304);
        expect(await res.text()).toBe('');
        expect(res.headers.get('ETag')).toBe(etag);
        expect(res.headers.get('Cache-Control')).toBe(FINAL);
        expect(res.headers.get('Vary')).toContain('Cookie');
        expect(readDaysMock).not.toHaveBeenCalled();
        expect(emptyDaysMock).not.toHaveBeenCalled();
        const completed = info.mock.calls.find(([event]) => event === 'request.completed');
        expect(completed?.[1]).toMatchObject({ route: '/api/site/[id]/days', status: 304, notModified: true });
        info.mockRestore();
    });

    it('answers a stale If-None-Match with the full body', async () => {
        store(finalWeek());
        const res = await get('from=2026-10-01&to=2026-10-03', { 'If-None-Match': '"stale"' });
        expect(res.status).toBe(200);
        expect((await res.json()).days).toHaveLength(3);
    });

    it('still checks access before answering 304', async () => {
        store(finalWeek());
        const etag = (await get('from=2026-10-01&to=2026-10-03')).headers.get('ETag') as string;
        verifyAccessMock.mockResolvedValueOnce(false);
        const res = await get('from=2026-10-01&to=2026-10-03', { 'If-None-Match': etag });
        expect(res.status).toBe(401);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(res.headers.get('ETag')).toBeNull();
    });

    it.each<[string, string, () => Row[]]>([
        ['an open day', 'from=2026-10-01&to=2026-10-03', () => [...finalWeek().slice(0, 2), dayRow(midnight('2026-10-03'), [], { status: 'open' })]],
        ['an unsettled empty day', 'from=2026-10-01&to=2026-10-03', () => [...finalWeek().slice(0, 2), dayRow(midnight('2026-10-03'), [], { status: 'empty' })]],
        ['a missing day', 'from=2026-10-01&to=2026-10-04', finalWeek],
        ['today', 'from=2026-10-26&to=2026-10-27', () => ['2026-10-26', '2026-10-27'].map(day => dayRow(midnight(day)))],
    ])('makes the browser revalidate a range with %s', async (_name, query, rows) => {
        store(rows());
        const res = await get(query);
        expect(res.headers.get('Cache-Control')).toBe(REVALIDATE);
        expect(res.headers.get('ETag')).toMatch(/^"/);
    });

    it('answers 304 for a partial range too, keeping no-cache', async () => {
        store(finalWeek());
        const etag = (await get('from=2026-10-01&to=2026-10-04')).headers.get('ETag') as string;
        const res = await get('from=2026-10-01&to=2026-10-04', { 'If-None-Match': etag });
        expect(res.status).toBe(304);
        expect(res.headers.get('Cache-Control')).toBe(REVALIDATE);
    });

    it('sends no ETag and no-store when a day changed between the version read and the payload read', async () => {
        store(finalWeek());
        readDaysMock.mockResolvedValue([...finalWeek().slice(0, 2), dayRow(midnight('2026-10-03'), [], { fetchedAt: new Date('2026-10-27T18:00:00Z') })]);
        const res = await get('from=2026-10-01&to=2026-10-03');
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(res.headers.get('ETag')).toBeNull();
    });

    it('keeps changedSince syncs out of every cache', async () => {
        readDaysMock.mockResolvedValue(finalWeek());
        const res = await get('from=2026-10-01&to=2026-10-03&changedSince=2026-10-01T00:00:00Z', { 'If-None-Match': '*' });
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(res.headers.get('ETag')).toBeNull();
        expect(versionsMock).not.toHaveBeenCalled();
    });

    it('keeps a fill out of every cache', async () => {
        readDaysMock.mockResolvedValue(finalWeek());
        boundaryMock.mockResolvedValue(null);
        siteMock.mockResolvedValue({ id: 'site-1', timezone: TZ, installed: new Date('2026-01-01T06:00:00Z') });
        planMissingMock.mockResolvedValue([]);
        const res = await POST(new Request(URL_BASE, { method: 'POST', body: JSON.stringify({ from: '2026-10-01', days: 3 }) }),
            { params: Promise.resolve({ id: 'site-1' }) });
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(res.headers.get('ETag')).toBeNull();
    });
});

describe('site day records fill', () => {
    const fill = (body: unknown, siteId = 'site-a') => POST(new Request(`https://example.test/api/site/${siteId}/days`, {
        method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), { params: Promise.resolve({ id: siteId }) });
    const valid = { from: '2026-10-24', days: 3 };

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
        ['a missing from', { days: 1 }],
        ['an impossible date', { from: '2026-02-30', days: 1 }],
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
        expect((await fill({ from: '2019-06-01', days: 1 })).status).toBe(200);
        expect(ensureMock).not.toHaveBeenCalled();
        siteMock.mockResolvedValueOnce({ id: 'site-a', timezone: TZ, installed: new Date('2019-01-01T18:00:00Z') });
        expect((await fill({ from: '2019-06-01', days: 1 })).status).toBe(200);
        expect(ensureMock.mock.calls[0][1]).toEqual(midnight('2019-06-01'));
    });

    it('requires access to the site', async () => {
        verifyAccessMock.mockResolvedValueOnce(false);
        expect((await fill(valid)).status).toBe(401);
        expect(ensureMock).not.toHaveBeenCalled();
    });

    it('returns 404 for a missing site', async () => {
        siteMock.mockResolvedValueOnce(null);
        expect((await fill(valid)).status).toBe(404);
        expect(ensureMock).not.toHaveBeenCalled();
    });

    it('fills history for every user with site access', async () => {
        const response = await fill(valid);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toMatchObject({ version: 1, timeZone: TZ });
        expect(body).not.toHaveProperty('enabled');
        expect(ensureMock).toHaveBeenCalledOnce();
    });

    it('fills the site-local slice with a short budget, then returns its stored days', async () => {
        const start = midnight('2026-10-24');
        readDaysMock.mockResolvedValueOnce([dayRow(start, [sample(start, 5)])]);
        const res = await fill(valid);
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(clientMock).toHaveBeenCalledWith('site-a', { rateLimit: 'surface' });
        expect(ensureMock).toHaveBeenCalledWith('site-a', start, midnight('2026-10-27'), undefined, expect.objectContaining({ maxWindows: 3, maxTimeMs: 15000 }));
        expect(readDaysMock).toHaveBeenCalledWith('site-a', start, midnight('2026-10-27'), null, 3);
        const body = await res.json();
        expect(body).toMatchObject({ version: 1, timeZone: TZ, status: 'complete', historyStart: '2024-03-10' });
        expect(body).not.toHaveProperty('enabled');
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
        const res = await fill({ from: '2026-07-27', days: 92 });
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
            retryAt: '2026-10-27T19:30:00.000Z', retryAfterSource: 'header', changedDays: [] });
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

    it('reports the route, days returned and response bytes on request.completed', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        store([dayRow(midnight('2026-10-20')), dayRow(midnight('2026-10-21'))]);
        const res = await get('from=2026-10-20&to=2026-10-22');
        const text = await res.text();
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Type')).toContain('application/json');
        // 2026-10-22 is missing, so the browser revalidates.
        expect(res.headers.get('Cache-Control')).toBe('private, no-cache');
        const completed = info.mock.calls.find(([event]) => event === 'request.completed');
        expect(completed?.[1]).toMatchObject({
            route: '/api/site/[id]/days', method: 'GET', status: 200, siteId: 'site-1',
            days: JSON.parse(text).days.length, storedDays: 2, responseBytes: Buffer.byteLength(text),
        });
        expect(completed?.[1]).not.toHaveProperty('notModified');
        expect(JSON.parse(text).days).toHaveLength(3);
        info.mockRestore();
    });
});
