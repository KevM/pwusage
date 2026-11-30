import { Temporal } from '@js-temporal/polyfill';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { verifyAccessMock, siteMock, readDaysMock, emptyDaysMock } = vi.hoisted(() => ({
    verifyAccessMock: vi.fn(), siteMock: vi.fn(), readDaysMock: vi.fn(), emptyDaysMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verifyAccessMock }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = siteMock; } }));
vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/lib/prototypes/compact-history-store', () => ({ CompactHistoryStore: class { getEmptyDays = emptyDaysMock; } }));
// The month-splitting cache is covered by settled-solar-archive-cache.test.ts; here it forwards one read.
vi.mock('@/lib/settled-solar-archive-cache', () => ({
    readEnergyDaysWithSettledCache: (p: { siteId: string; from: Date; end: Date; changedSince: Date | null; limit: number }) =>
        readDaysMock(p.siteId, p.from, p.end, p.changedSince, p.limit),
}));

import { GET } from './route';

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
const get = (query: string) => GET(new Request(`${URL_BASE}?${query}`), { params: Promise.resolve({ id: 'site-1' }) });

describe('site day records', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // 2026-10-27 13:30 in Chicago.
        vi.setSystemTime(new Date('2026-10-27T18:30:00.000Z'));
        verifyAccessMock.mockResolvedValue(true);
        siteMock.mockResolvedValue({ id: 'site-1', timezone: TZ });
        readDaysMock.mockReset();
        readDaysMock.mockResolvedValue([]);
        emptyDaysMock.mockReset();
        emptyDaysMock.mockResolvedValue([]);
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
        expect(await res.json()).toEqual({ version: 1, enabled: true, timeZone: TZ, nextFrom: null, days: [
            expect.objectContaining({ day: '2026-10-27', status: 'missing' }),
        ] });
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
        expect(await res.json()).toEqual({ version: 1, enabled: true, timeZone: TZ, days: [], nextFrom: null });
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
        expect(await res.json()).toEqual({ version: 1, enabled: true, timeZone: TZ, days: [], nextFrom: null });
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
        emptyDaysMock.mockResolvedValueOnce([{ dayStart: midnight('2026-10-02'), fetchedAt: new Date('2026-10-27T12:00:00Z'), settled: true }]);
        readDaysMock.mockResolvedValueOnce([
            dayRow(midnight('2026-10-02'), [], { status: 'empty', fetchedAt: null }),
            dayRow(midnight('2026-10-03'), [], { status: 'empty', fetchedAt: null }),
            dayRow(midnight('2026-10-04'), [], { status: 'open' }),
        ]);
        const body = await (await get('from=2026-10-02&to=2026-10-04')).json();
        expect(emptyDaysMock).toHaveBeenCalledWith('site-1', midnight('2026-10-02'), midnight('2026-10-05'), expect.any(Date));
        expect(body.days.map((d: { final: boolean }) => d.final)).toEqual([true, false, false]);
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
