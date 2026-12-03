import { Temporal } from '@js-temporal/polyfill';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
    verifyAccessMock,
    siteMock,
    importStatusMock,
    refreshTodayMock,
    versionsMock,
    historyRevisionMock,
    readDaysMock,
} = vi.hoisted(() => ({
    verifyAccessMock: vi.fn(),
    siteMock: vi.fn(),
    importStatusMock: vi.fn(),
    refreshTodayMock: vi.fn(),
    versionsMock: vi.fn(),
    historyRevisionMock: vi.fn(),
    readDaysMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verifyAccessMock }));
vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSite = siteMock;
        getImportStatus = importStatusMock;
    },
}));
vi.mock('@/lib/today-refresh', () => ({ refreshTodayData: refreshTodayMock }));
vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/lib/prototypes/compact-history-store', () => ({
    CompactHistoryStore: class {
        getDayVersions = versionsMock;
    },
}));
vi.mock('@/lib/mobile-history-revision', () => ({
    readMobileHistoryRevision: historyRevisionMock,
}));
vi.mock('@/lib/history-day-reads', () => ({
    readEnergyHistoryDays: (p: { siteId: string; from: Date; end: Date; changedSince: Date | null; limit: number }) =>
        readDaysMock(p.siteId, p.from, p.end, p.changedSince, p.limit),
}));

import { POST } from './route';

const TZ = 'America/Chicago';
const URL_BASE = 'https://example.test/api/site/site-a/days/today/refresh';
const SLOT_MS = 300_000;

const midnight = (date: string) =>
    new Date(Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: TZ }).toInstant().epochMilliseconds);

const sample = (timestamp: Date, solarWh = 50) => ({
    timestamp,
    solarWh,
    loadWh: 100,
    gridWh: 50,
    batteryWh: 0,
    batterySoc: 70,
});

const dayRow = (dayStart: Date, samples = [sample(dayStart)], overrides: Record<string, unknown> = {}) => ({
    dayStart,
    status: 'open' as 'open' | 'complete' | 'gapped' | 'empty',
    fetchedAt: new Date('2026-10-27T18:25:00.000Z'),
    expectedSlots: 288,
    samples,
    ...overrides,
});

const versionOf = (row: ReturnType<typeof dayRow>, revision = 'rev-1', checksum = 'sum-1') => ({
    dayStart: row.dayStart,
    status: row.status,
    fetchedAt: row.fetchedAt,
    expectedSlots: row.expectedSlots,
    revision,
    payloadChecksum: row.status === 'empty' ? null : checksum,
    settledEmpty: false,
});

function callRefresh(
    options: { siteId?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
) {
    const siteId = options.siteId ?? 'site-a';
    const body = options.rawBody !== undefined
        ? options.rawBody
        : options.body !== undefined
            ? JSON.stringify(options.body)
            : undefined;
    return POST(
        new Request(URL_BASE, {
            method: 'POST',
            headers: {
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...options.headers,
            },
            ...(body !== undefined ? { body } : {}),
        }),
        { params: Promise.resolve({ id: siteId }) },
    );
}

describe('POST /api/site/[id]/days/today/refresh', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        // 2026-10-27 13:30 in America/Chicago (18:30Z)
        vi.setSystemTime(new Date('2026-10-27T18:30:00.000Z'));
        vi.resetAllMocks();
        vi.unstubAllEnvs();
        verifyAccessMock.mockResolvedValue(true);
        siteMock.mockResolvedValue({ id: 'site-a', timezone: TZ });
        importStatusMock.mockResolvedValue({ isImporting: false, lastImportAt: 0 });
        refreshTodayMock.mockResolvedValue({ status: 'no-new-rows' });
        versionsMock.mockResolvedValue([]);
        historyRevisionMock.mockResolvedValue({ revision: 'r0', priorRevision: '', latest: null, hasFutureSamples: false });
        readDaysMock.mockResolvedValue([]);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.useRealTimers();
    });

    it('rejects missing siteId, unauthorized callers, and missing sites before touching history', async () => {
        expect((await callRefresh({ siteId: '' })).status).toBe(400);
        expect(verifyAccessMock).not.toHaveBeenCalled();

        verifyAccessMock.mockResolvedValueOnce(false);
        const unauth = await callRefresh({ body: { force: true } });
        expect(unauth.status).toBe(401);
        expect(unauth.headers.get('Cache-Control')).toBe('private, no-store');
        expect(siteMock).not.toHaveBeenCalled();
        expect(refreshTodayMock).not.toHaveBeenCalled();

        siteMock.mockResolvedValueOnce(null);
        const notFound = await callRefresh({});
        expect(notFound.status).toBe(404);
        expect(refreshTodayMock).not.toHaveBeenCalled();
    });

    it.each([
        ['malformed JSON', '{'],
        ['array JSON', '[]'],
        ['null JSON', 'null'],
        ['primitive JSON', '"hello"'],
        ['non-boolean force', JSON.stringify({ force: 'true' })],
        ['non-boolean checkOnly', JSON.stringify({ checkOnly: 1 })],
        ['non-string knownEtag', JSON.stringify({ knownEtag: 123 })],
        ['both force and checkOnly true', JSON.stringify({ force: true, checkOnly: true })],
    ])('returns 400 for invalid body: %s', async (_label, rawBody) => {
        const res = await callRefresh({ rawBody });
        expect(res.status).toBe(400);
        expect(res.headers.get('Cache-Control')).toBe('private, no-store');
        expect(siteMock).not.toHaveBeenCalled();
        expect(refreshTodayMock).not.toHaveBeenCalled();
    });

    it('accepts an empty body as default {} and skips Tesla when today is fresh', async () => {
        const todayStart = midnight('2026-10-27');
        const recentSample = new Date(Date.now() - 5 * 60_000);
        const row = dayRow(todayStart, [sample(todayStart, 42), sample(recentSample, 88)]);
        versionsMock.mockResolvedValue([versionOf(row)]);
        historyRevisionMock.mockResolvedValue({ revision: 'r1', priorRevision: '', latest: recentSample, hasFutureSamples: false });
        readDaysMock.mockResolvedValue([row]);

        const res = await callRefresh();
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('private, no-store');
        expect(res.headers.get('X-PWUsage-History-Refresh')).toBe('current');
        expect(body.etag).toMatch(/^"[A-Za-z0-9_-]+"$/);
        expect(refreshTodayMock).not.toHaveBeenCalled();
        expect(readDaysMock).toHaveBeenCalledWith('site-a', todayStart, midnight('2026-10-28'), null, 1);
        expect(body).toEqual({
            version: 1,
            timeZone: TZ,
            status: 'current',
            unchanged: false,
            etag: body.etag,
            day: expect.objectContaining({
                day: '2026-10-27',
                dayStart: todayStart.toISOString(),
                status: 'open',
                final: false,
                totals: expect.objectContaining({ solarWh: 130 }),
            }),
        });
    });

    it('returns 200 with unchanged: true and skips reading payloads when knownEtag matches', async () => {
        const todayStart = midnight('2026-10-27');
        const recentSample = new Date(Date.now() - 5 * 60_000);
        const row = dayRow(todayStart, [sample(todayStart, 42)]);
        versionsMock.mockResolvedValue([versionOf(row)]);
        historyRevisionMock.mockResolvedValue({ revision: 'r1', priorRevision: '', latest: recentSample, hasFutureSamples: false });
        readDaysMock.mockResolvedValue([row]);

        const first = await callRefresh({});
        const { etag } = await first.json();
        expect(etag).toBeTruthy();

        readDaysMock.mockClear();
        const conditional = await callRefresh({ body: { knownEtag: etag } });
        const conditionalBody = await conditional.json();
        expect(conditional.status).toBe(200);
        expect(conditional.headers.get('Cache-Control')).toBe('private, no-store');
        expect(conditional.headers.get('X-PWUsage-History-Refresh')).toBe('current');
        expect(conditionalBody).toEqual({
            version: 1,
            timeZone: TZ,
            status: 'current',
            unchanged: true,
            day: null,
            etag,
        });
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('returns 200 with updated day and new etag when knownEtag is stale', async () => {
        const todayStart = midnight('2026-10-27');
        const recentSample = new Date(Date.now() - 5 * 60_000);
        const row = dayRow(todayStart, [sample(todayStart, 42)]);
        versionsMock.mockResolvedValue([versionOf(row, 'rev-2', 'sum-2')]);
        historyRevisionMock.mockResolvedValue({ revision: 'r2', priorRevision: '', latest: recentSample, hasFutureSamples: false });
        readDaysMock.mockResolvedValue([row]);

        const res = await callRefresh({ body: { knownEtag: '"old-etag"' } });
        expect(res.status).toBe(200);
        expect(readDaysMock).toHaveBeenCalledTimes(1);
        const body = await res.json();
        expect(body.unchanged).toBe(false);
        expect(body.etag).toMatch(/^"[A-Za-z0-9_-]+"$/);
        expect(body.day).toBeTruthy();
    });

    it('refreshes stale history in default mode with 5-minute minIntervalMs and returns changed', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const todayStart = midnight('2026-10-27');
        const staleSample = new Date(Date.now() - 45 * 60_000);
        const newSample = new Date(Date.now() - 5 * 60_000);
        const oldRow = dayRow(todayStart, [sample(staleSample, 10)], { fetchedAt: staleSample });
        const newRow = dayRow(todayStart, [sample(staleSample, 10), sample(newSample, 20)], { fetchedAt: newSample });

        versionsMock
            .mockResolvedValueOnce([versionOf(oldRow, 'rev-1', 'sum-1')])
            .mockResolvedValueOnce([versionOf(newRow, 'rev-2', 'sum-2')]);
        historyRevisionMock
            .mockResolvedValueOnce({ revision: 'r1', priorRevision: '', latest: staleSample, hasFutureSamples: false })
            .mockResolvedValueOnce({ revision: 'r2', priorRevision: '', latest: newSample, hasFutureSamples: false });
        refreshTodayMock.mockResolvedValue({ status: 'persisted', rowsPersisted: 1 });
        readDaysMock.mockResolvedValue([newRow]);

        const res = await callRefresh({});
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(res.headers.get('X-PWUsage-History-Refresh')).toBe('changed');
        expect(refreshTodayMock).toHaveBeenCalledWith('site-a', { minIntervalMs: 5 * 60_000 });
        expect(body.status).toBe('changed');
        expect(body.day.totals.solarWh).toBe(30);
        expect(info).toHaveBeenCalledWith(
            'mobile.history.checked',
            expect.objectContaining({
                route: '/api/site/[id]/days/today/refresh',
                siteId: 'site-a',
                manual: false,
                followUp: false,
                outcome: 'changed',
                importResult: 'persisted',
            }),
        );
        info.mockRestore();
    });

    it('forces Tesla refresh when force=true and forwards MOBILE_MANUAL_IMPORT_NO_COOLDOWN', async () => {
        const todayStart = midnight('2026-10-27');
        const recent = new Date(Date.now() - 2 * 60_000);
        const row = dayRow(todayStart, [sample(recent, 55)]);
        versionsMock.mockResolvedValue([versionOf(row)]);
        historyRevisionMock.mockResolvedValue({ revision: 'r1', priorRevision: '', latest: recent, hasFutureSamples: false });
        readDaysMock.mockResolvedValue([row]);

        await callRefresh({ body: { force: true } });
        expect(refreshTodayMock).toHaveBeenCalledWith('site-a', { force: true, timeoutMs: 10_000 });

        vi.stubEnv('MOBILE_MANUAL_IMPORT_NO_COOLDOWN', 'true');
        await callRefresh({ body: { force: true } });
        expect(refreshTodayMock).toHaveBeenLastCalledWith('site-a', {
            force: true,
            timeoutMs: 10_000,
            skipCooldown: true,
        });
    });

    it('returns unchanged: true on a forced refresh when only fetchedAt advanced', async () => {
        const todayStart = midnight('2026-10-27');
        const recent = new Date(Date.now() - 2 * 60_000);
        const firstRow = dayRow(todayStart, [sample(recent, 55)], { fetchedAt: new Date(Date.now() - 60_000) });
        const secondRow = dayRow(todayStart, [sample(recent, 55)], { fetchedAt: new Date() });

        versionsMock.mockResolvedValueOnce([versionOf(firstRow, 'rev-1', 'sum-1')]);
        historyRevisionMock.mockResolvedValueOnce({ revision: 'r1', priorRevision: '', latest: recent, hasFutureSamples: false });
        readDaysMock.mockResolvedValueOnce([firstRow]);

        const first = await callRefresh({});
        const { etag } = await first.json();
        expect(etag).toBeTruthy();

        readDaysMock.mockClear();
        refreshTodayMock.mockResolvedValueOnce({ status: 'persisted', rowsPersisted: 0 });
        versionsMock.mockResolvedValueOnce([versionOf(secondRow, 'rev-1', 'sum-1')]);
        historyRevisionMock.mockResolvedValueOnce({ revision: 'r1', priorRevision: '', latest: recent, hasFutureSamples: false });

        const forced = await callRefresh({ body: { force: true, knownEtag: etag } });
        const forcedBody = await forced.json();
        expect(forced.status).toBe(200);
        expect(forcedBody).toMatchObject({ unchanged: true, day: null, etag });
        expect(readDaysMock).not.toHaveBeenCalled();
    });

    it('supports checkOnly=true without calling Tesla across pending, failed, overdue, and current states', async () => {
        const todayStart = midnight('2026-10-27');

        // 1) Importing in progress -> pending
        importStatusMock.mockResolvedValueOnce({ isImporting: true, lastImportAt: Date.now() });
        const pendingRes = await callRefresh({ body: { checkOnly: true } });
        expect(pendingRes.headers.get('X-PWUsage-History-Refresh')).toBe('pending');
        expect((await pendingRes.json()).status).toBe('pending');
        expect(refreshTodayMock).not.toHaveBeenCalled();

        // 2) Lease released > 90s ago while still stale -> failed
        importStatusMock.mockResolvedValueOnce({ isImporting: false, lastImportAt: Date.now() - 120_000 });
        const failedRes = await callRefresh({ body: { checkOnly: true } });
        expect(failedRes.headers.get('X-PWUsage-History-Refresh')).toBe('failed');

        // 3) Lease released <= 90s ago while still missing past 1h grace -> overdue
        importStatusMock.mockResolvedValueOnce({ isImporting: false, lastImportAt: Date.now() - 20_000 });
        const overdueRes = await callRefresh({ body: { checkOnly: true } });
        expect(overdueRes.headers.get('X-PWUsage-History-Refresh')).toBe('overdue');

        // 4) Recent sample -> current
        const recent = new Date(Date.now() - 3 * 60_000);
        const row = dayRow(todayStart, [sample(recent)]);
        versionsMock.mockResolvedValue([versionOf(row)]);
        historyRevisionMock.mockResolvedValue({ revision: 'r1', priorRevision: '', latest: recent, hasFutureSamples: false });
        readDaysMock.mockResolvedValue([row]);
        importStatusMock.mockResolvedValueOnce({ isImporting: false, lastImportAt: Date.now() - 200_000 });
        const currentRes = await callRefresh({ body: { checkOnly: true } });
        expect(currentRes.headers.get('X-PWUsage-History-Refresh')).toBe('current');
    });

    it('reports awaiting-data during the first hour after site midnight and overdue afterwards', async () => {
        // 2026-10-27 00:30 in Chicago = 05:30Z
        vi.setSystemTime(new Date('2026-10-27T05:30:00.000Z'));
        const early = await callRefresh({});
        expect(early.status).toBe(200);
        expect(early.headers.get('X-PWUsage-History-Refresh')).toBe('awaiting-data');
        expect((await early.json()).day).toBeNull();

        // 2026-10-27 01:30 in Chicago = 06:30Z
        vi.setSystemTime(new Date('2026-10-27T06:30:00.000Z'));
        const late = await callRefresh({});
        expect(late.headers.get('X-PWUsage-History-Refresh')).toBe('overdue');
    });

    it.each([
        ['in-flight', 'pending'],
        ['throttled', 'throttled'],
        ['error', 'failed'],
    ] as const)('maps refreshTodayData %s to X-PWUsage-History-Refresh=%s', async (refreshResult, expectedStatus) => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        refreshTodayMock.mockResolvedValueOnce({ status: refreshResult, errorMessage: 'details' });

        const res = await callRefresh({ body: { force: true } });
        expect(res.status).toBe(200);
        expect(res.headers.get('X-PWUsage-History-Refresh')).toBe(expectedStatus);
        expect((await res.json()).status).toBe(expectedStatus);
        warn.mockRestore();
    });

    it('returns 409 TESLA_CONNECTION_REQUIRED on connection-required or no-tokens', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        for (const status of ['connection-required', 'no-tokens'] as const) {
            refreshTodayMock.mockResolvedValueOnce({ status });
            const res = await callRefresh({ body: { force: true } });
            expect(res.status).toBe(409);
            expect(res.headers.get('Cache-Control')).toBe('private, no-store');
            expect(res.headers.get('X-PWUsage-History-Refresh')).toBe('failed');
            expect(await res.json()).toEqual({
                error: 'Reconnect Tesla to update your data.',
                code: 'TESLA_CONNECTION_REQUIRED',
            });
        }
        warn.mockRestore();
    });

    it('omits ETag header and returns etag=null when metadata and payload read disagree', async () => {
        const todayStart = midnight('2026-10-27');
        const recent = new Date(Date.now() - 5 * 60_000);
        const rowV1 = dayRow(todayStart, [sample(todayStart)], { fetchedAt: new Date(recent.getTime() - SLOT_MS) });
        const rowV2 = dayRow(todayStart, [sample(todayStart), sample(recent)], { fetchedAt: recent });

        versionsMock.mockResolvedValue([versionOf(rowV1)]);
        historyRevisionMock.mockResolvedValue({ revision: 'r1', priorRevision: '', latest: recent, hasFutureSamples: false });
        readDaysMock.mockResolvedValue([rowV2]);

        const res = await callRefresh({});
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(res.headers.get('ETag')).toBeNull();
        expect(body.etag).toBeNull();
        expect(body.day).toBeTruthy();
    });

    it('degrades to full 200 payload with etag=null when post-refresh metadata reread fails, even if knownEtag is *', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const todayStart = midnight('2026-10-27');
        const row = dayRow(todayStart, [sample(todayStart)]);
        refreshTodayMock.mockResolvedValueOnce({ status: 'persisted', rowsPersisted: 1 });
        versionsMock.mockRejectedValueOnce(new Error('pooler timeout'));
        readDaysMock.mockResolvedValueOnce([row]);

        const res = await callRefresh({ body: { force: true, knownEtag: '*' } });
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(res.headers.get('X-PWUsage-History-Refresh')).toBe('changed');
        expect(body.unchanged).toBe(false);
        expect(body.etag).toBeNull();
        expect(body.day).toBeTruthy();
        warn.mockRestore();
    });

    it('maps thrown Tesla auth errors to 409 TESLA_CONNECTION_REQUIRED', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { TeslaAuthError } = await import('@/lib/tesla-client');
        versionsMock.mockRejectedValueOnce(new TeslaAuthError('revoked', 401));

        const res = await callRefresh({});
        expect(res.status).toBe(409);
        expect(res.headers.get('Cache-Control')).toBe('private, no-store');
        expect(res.headers.get('X-PWUsage-History-Refresh')).toBe('failed');
        expect(await res.json()).toMatchObject({ code: 'TESLA_CONNECTION_REQUIRED' });
        errSpy.mockRestore();
    });
});
