import { describe, expect, it, vi } from 'vitest';
import {
    changedDaysTouchDate,
    MAX_FILL_DAYS,
    MAX_SYNC_ATTEMPTS,
    planSyncSlices,
    refreshTodayViaDayRefresh,
    requestTodayRefresh,
    runDataSync,
    runSyncStep,
    type DataSyncDeps,
    type DayFillRecord,
    type DayFillResponse,
} from './data-sync-client';

function dayRecord(day: string, fetchedAt: string | null, status = 'complete'): DayFillRecord {
    return {
        day,
        dayStart: `${day}T06:00:00.000Z`,
        status,
        final: status === 'complete' || status === 'gapped',
        fetchedAt,
    };
}

function jsonResponse(body: Partial<DayFillResponse> | Record<string, unknown>, status = 200, headers?: Record<string, string>): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
    });
}

function makeDeps(responses: Array<(url: string, init?: RequestInit) => Response | Promise<Response>>) {
    const queue = [...responses];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const next = queue.shift();
        if (!next) throw new Error(`unexpected request: ${String(input)}`);
        return next(String(input), init);
    });
    const onHistoryChanged = vi.fn();
    const onStatus = vi.fn();
    const onIdle = vi.fn();
    const sleep = vi.fn(async () => undefined);
    const controller = new AbortController();
    const d: DataSyncDeps = {
        siteId: 's1',
        siteTimezone: 'UTC',
        fetch: fetchMock as unknown as typeof fetch,
        signal: controller.signal,
        onStatus,
        onIdle,
        onHistoryChanged,
        sleep,
        now: () => new Date('2026-11-19T18:00:00.000Z'),
    };
    return { d, fetchMock, onHistoryChanged, onStatus, onIdle, sleep, controller };
}

const pastPeriod = {
    start: new Date('2026-09-01T00:00:00.000Z'),
    end: new Date('2026-10-01T00:00:00.000Z'),
};

const currentPeriod = {
    start: new Date('2026-11-01T00:00:00.000Z'),
    end: new Date('2026-12-01T00:00:00.000Z'),
    viewDate: new Date('2026-11-19T00:00:00.000Z'),
};

describe('planSyncSlices', () => {
    const now = new Date('2026-11-19T18:00:00.000Z');

    it('clamps end to yesterday (excludes today) and prioritizes viewDate hot zone first', () => {
        const slices = planSyncSlices(currentPeriod, now, 'UTC');
        // Past complete days: 2026-11-01 .. 2026-11-18 (exclusive 2026-11-19).
        // Hot zone around 2026-11-19 is 2026-11-16..2026-11-18 (3 days), then 2026-11-01..2026-11-15 (15 days).
        expect(slices).toEqual([
            { from: '2026-11-16', days: 3 },
            { from: '2026-11-01', days: 15 },
        ]);
    });

    it('chunks ranges longer than 92 days into <= 92-day slices', () => {
        const longRange = {
            start: new Date('2026-01-01T00:00:00.000Z'),
            end: new Date('2026-08-01T00:00:00.000Z'),
        };
        const slices = planSyncSlices(longRange, now, 'UTC');
        expect(slices.every(s => s.days >= 1 && s.days <= MAX_FILL_DAYS)).toBe(true);
        const totalDays = slices.reduce((sum, s) => sum + s.days, 0);
        // Jan(31)+Feb(28)+Mar(31)+Apr(30)+May(31)+Jun(30)+Jul(31) = 212
        expect(totalDays).toBe(212);
    });

    it('returns empty when range starts on or after today without a viewDate', () => {
        const todayRange = {
            start: new Date('2026-11-19T00:00:00.000Z'),
            end: new Date('2026-11-20T00:00:00.000Z'),
        };
        expect(planSyncSlices(todayRange, now, 'UTC')).toEqual([]);
    });

    it('includes the prior site-local day when viewing the first day of a billing cycle', () => {
        const firstDayRange = {
            start: new Date('2026-11-01T00:00:00.000Z'),
            end: new Date('2026-12-01T00:00:00.000Z'),
            viewDate: new Date('2026-11-01T00:00:00.000Z'),
        };
        const slices = planSyncSlices(firstDayRange, now, 'UTC');
        // Hot zone starts at 2026-10-31 (prior site day) through 2026-11-04 (5 days), then 2026-11-05..2026-11-18 (14 days).
        expect(slices).toEqual([
            { from: '2026-10-31', days: 5 },
            { from: '2026-11-05', days: 14 },
        ]);
    });
});

describe('runDataSync with POST /api/site/[id]/days', () => {
    it('an already-covered period causes zero refreshes', async () => {
        const oldFetchedAt = '2026-11-10T00:00:00.000Z';
        const { d, fetchMock, onHistoryChanged } = makeDeps([
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'complete', days: [dayRecord('2026-11-18', oldFetchedAt)] }),
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'complete', days: [dayRecord('2026-11-01', oldFetchedAt)] }),
        ]);
        expect(await runDataSync(d, currentPeriod)).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock).toHaveBeenNthCalledWith(
            1,
            '/api/site/s1/days',
            expect.objectContaining({
                method: 'POST',
                body: JSON.stringify({ from: '2026-11-16', days: 3 }),
            }),
        );
        expect(fetchMock).toHaveBeenNthCalledWith(
            2,
            '/api/site/s1/days',
            expect.objectContaining({
                method: 'POST',
                body: JSON.stringify({ from: '2026-11-01', days: 15 }),
            }),
        );
        expect(onHistoryChanged).not.toHaveBeenCalled();
    });

    it('newly filled days refresh once as soon as they arrive, even with client clock skew', async () => {
        const oldFetchedAt = '2026-11-10T00:00:00.000Z';
        // Server fetchedAt is 10s behind the browser clock; server-reported changedDays still triggers refresh.
        const serverFetchedAt = '2026-11-19T17:59:50.000Z';
        const { d, onHistoryChanged } = makeDeps([
            () => jsonResponse({
                version: 1,
                timeZone: 'UTC',
                status: 'complete',
                changedDays: ['2026-11-18'],
                days: [dayRecord('2026-11-18', serverFetchedAt)],
            }),
            () => jsonResponse({
                version: 1,
                timeZone: 'UTC',
                status: 'complete',
                changedDays: [],
                days: [dayRecord('2026-11-01', oldFetchedAt)],
            }),
        ]);
        expect(await runDataSync(d, currentPeriod)).toBe(true);
        expect(onHistoryChanged).toHaveBeenCalledTimes(1);
        expect(onHistoryChanged).toHaveBeenCalledWith(['2026-11-18']);
    });

    it('refreshes when another client updated the rendered period revision even if changedDays is empty', async () => {
        const knownRevision = { current: 'rev-old' as string | null };
        const { d, fetchMock, onHistoryChanged } = makeDeps([
            () => jsonResponse({
                version: 1,
                timeZone: 'UTC',
                status: 'complete',
                changedDays: [],
                historyRevision: 'rev-new',
                days: [dayRecord('2026-09-01', '2026-11-19T17:59:55.000Z')],
            }),
        ]);
        d.period = pastPeriod;
        d.knownRevision = knownRevision;

        expect(await runDataSync(d, pastPeriod)).toBe(true);
        expect(fetchMock).toHaveBeenCalledWith(
            '/api/site/s1/days',
            expect.objectContaining({
                body: JSON.stringify({
                    from: '2026-09-01',
                    days: 30,
                    periodStart: pastPeriod.start.toISOString(),
                    periodEnd: pastPeriod.end.toISOString(),
                }),
            }),
        );
        expect(onHistoryChanged).toHaveBeenCalledTimes(1);
        expect(knownRevision.current).toBe('rev-new');
    });

    it('retries partial responses and detects newly appearing days on subsequent attempts', async () => {
        const oldFetchedAt = '2026-09-02T00:00:00.000Z';
        const { d, fetchMock, onHistoryChanged } = makeDeps([
            // Attempt 1: 2026-09-01 already stored (old), 2026-09-02 missing -> no change yet
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'partial', changedDays: [], days: [dayRecord('2026-09-01', oldFetchedAt)] }),
            // Attempt 2: 2026-09-02 filled -> changed!
            () => jsonResponse({
                version: 1,
                timeZone: 'UTC',
                status: 'complete',
                changedDays: ['2026-09-02'],
                days: [dayRecord('2026-09-01', oldFetchedAt), dayRecord('2026-09-02', '2026-11-19T18:00:02.000Z')],
            }),
        ]);
        expect(await runDataSync(d, pastPeriod)).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(onHistoryChanged).toHaveBeenCalledTimes(1);
        expect(onHistoryChanged).toHaveBeenCalledWith(['2026-09-02']);
    });

    it('retries busy responses with backoff and stops after consecutive busy answers', async () => {
        const { d, fetchMock, sleep, onHistoryChanged } = makeDeps([
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'busy', days: [] }),
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'busy', days: [] }),
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'busy', days: [] }),
        ]);
        expect(await runDataSync(d, pastPeriod)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(sleep).toHaveBeenNthCalledWith(1, 1000);
        expect(sleep).toHaveBeenNthCalledWith(2, 2000);
        expect(onHistoryChanged).not.toHaveBeenCalled();
    });

    it('respects 529 + Retry-After and retries after waiting', async () => {
        const { d, fetchMock, sleep, onHistoryChanged } = makeDeps([
            () => jsonResponse({ code: 'TESLA_RATE_LIMITED' }, 529, { 'Retry-After': '3' }),
            () => jsonResponse({
                version: 1,
                timeZone: 'UTC',
                status: 'complete',
                changedDays: ['2026-09-01'],
                days: [dayRecord('2026-09-01', '2026-11-19T18:00:05.000Z')],
            }),
        ]);
        expect(await runDataSync(d, pastPeriod)).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledWith(3000);
        expect(onHistoryChanged).toHaveBeenCalledTimes(1);
    });

    it('notifies written days on 529 even when Retry-After exceeds cap and sync stops', async () => {
        const { d, fetchMock, onHistoryChanged } = makeDeps([
            () => jsonResponse(
                { code: 'TESLA_RATE_LIMITED', changedDays: ['2026-09-01'] },
                529,
                { 'Retry-After': '120' },
            ),
        ]);
        expect(await runDataSync(d, pastPeriod)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(onHistoryChanged).toHaveBeenCalledTimes(1);
        expect(onHistoryChanged).toHaveBeenCalledWith(['2026-09-01']);
    });

    it('stops cleanly on 409 TESLA_CONNECTION_REQUIRED without continuing to later chunks', async () => {
        const { d, fetchMock, onHistoryChanged } = makeDeps([
            () => jsonResponse({ error: 'Reconnect Tesla', code: 'TESLA_CONNECTION_REQUIRED' }, 409),
        ]);
        expect(await runDataSync(d, currentPeriod)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(onHistoryChanged).not.toHaveBeenCalled();
    });

    it('stops on 500 error without refreshing', async () => {
        const { d, fetchMock, onHistoryChanged, onIdle } = makeDeps([
            () => new Response('boom', { status: 500 }),
        ]);
        expect(await runDataSync(d, pastPeriod)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(onHistoryChanged).not.toHaveBeenCalled();
        expect(onIdle).toHaveBeenCalledTimes(1);
    });

    it('stops after two consecutive idle partials with no day changes', async () => {
        const { d, fetchMock } = makeDeps(Array.from({ length: 5 }, () =>
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'partial', days: [] })));
        expect(await runDataSync(d, pastPeriod)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('enforces MAX_SYNC_ATTEMPTS while partial responses keep changing days', async () => {
        let idx = 1;
        const { d, fetchMock } = makeDeps(Array.from({ length: MAX_SYNC_ATTEMPTS + 3 }, () =>
            () => {
                const day = `2026-09-${String(idx++).padStart(2, '0')}`;
                return jsonResponse({
                    version: 1,
                    timeZone: 'UTC',
                    status: 'partial',
                    changedDays: [day],
                    days: [dayRecord(day, '2026-11-19T18:00:01.000Z')],
                });
            }));
        expect(await runDataSync(d, pastPeriod)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(MAX_SYNC_ATTEMPTS);
    });

    it('skips earlier slices wholly before historyStart', async () => {
        const { d, fetchMock } = makeDeps([
            // Hot zone returns historyStart = 2026-11-16, so 2026-11-01..2026-11-15 is skipped
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'complete', historyStart: '2026-11-16', days: [] }),
        ]);
        expect(await runDataSync(d, currentPeriod)).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('cancellation stops without reporting a change', async () => {
        const { d, controller, onHistoryChanged } = makeDeps([
            () => {
                controller.abort();
                return jsonResponse({ version: 1, timeZone: 'UTC', status: 'complete', days: [dayRecord('2026-11-18', '2026-11-19T18:00:01.000Z')] });
            },
        ]);
        expect(await runDataSync(d, currentPeriod)).toBe(false);
        expect(onHistoryChanged).not.toHaveBeenCalled();
    });
});

describe('runSyncStep', () => {
    it('encodes siteId in the URL', async () => {
        const { d, fetchMock } = makeDeps([
            () => jsonResponse({ version: 1, timeZone: 'UTC', status: 'complete', days: [] }),
        ]);
        d.siteId = 'site/123';
        const res = await runSyncStep(d, { from: '2026-09-01', days: 1 });
        expect(res.complete).toBe(true);
        expect(fetchMock).toHaveBeenCalledWith('/api/site/site%2F123/days', expect.anything());
    });
});

describe('requestTodayRefresh', () => {
    const okBody = { version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"e1"' };

    it('POSTs to /days/today/refresh with knownEtag and parses an unchanged answer', async () => {
        const { d, fetchMock } = makeDeps([() => jsonResponse(okBody)]);
        const outcome = await requestTodayRefresh(d.fetch, 'site/1', { knownEtag: '"e1"' }, d.signal);
        expect(fetchMock).toHaveBeenCalledWith('/api/site/site%2F1/days/today/refresh', expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ knownEtag: '"e1"' }),
        }));
        expect(outcome).toEqual({ kind: 'ok', response: okBody });
    });

    it('sends an empty body for the automatic stale check and force for a manual pull', async () => {
        const { d, fetchMock } = makeDeps([() => jsonResponse(okBody), () => jsonResponse(okBody)]);
        await requestTodayRefresh(d.fetch, 's1', {}, d.signal);
        await requestTodayRefresh(d.fetch, 's1', { force: true, knownEtag: null }, d.signal);
        expect(fetchMock.mock.calls[0][1]?.body).toBe('{}');
        expect(fetchMock.mock.calls[1][1]?.body).toBe('{"force":true}');
    });

    it('maps 409 TESLA_CONNECTION_REQUIRED to connection-required and other failures to error', async () => {
        const { d } = makeDeps([
            () => jsonResponse({ code: 'TESLA_CONNECTION_REQUIRED' }, 409),
            () => jsonResponse({ error: 'boom' }, 500),
            () => { throw new Error('network'); },
        ]);
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(await requestTodayRefresh(d.fetch, 's1', {}, d.signal)).toEqual({ kind: 'connection-required' });
        expect(await requestTodayRefresh(d.fetch, 's1', {}, d.signal)).toEqual({ kind: 'error', status: 500 });
        expect(await requestTodayRefresh(d.fetch, 's1', {}, d.signal)).toEqual({ kind: 'error' });
        errorSpy.mockRestore();
    });
});

describe('refreshTodayViaDayRefresh', () => {
    const ok = (status: string, etag: string | null, unchanged = false) => ({
        kind: 'ok' as const,
        response: { version: 1, timeZone: 'UTC', status: status as 'current', unchanged, day: null, etag },
    });

    it('notifies when the server imported new samples or the etag moved since the last look', async () => {
        const lastEtag = { current: null as string | null };
        const { d, onHistoryChanged } = makeDeps([]);
        const refresh = vi.fn()
            .mockResolvedValueOnce(ok('current', '"a"'))
            .mockResolvedValueOnce(ok('current', '"a"', true))
            .mockResolvedValueOnce(ok('current', '"b"', true))
            .mockResolvedValueOnce(ok('changed', '"c"'));

        // First look: nothing to compare against and nothing imported.
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag)).toBe(false);
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag)).toBe(false);
        // Another client imported meanwhile: the etag moved.
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag)).toBe(true);
        expect(onHistoryChanged).toHaveBeenLastCalledWith(['2026-11-19']);
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag)).toBe(true);
        expect(onHistoryChanged).toHaveBeenCalledTimes(2);
        expect(lastEtag.current).toBe('"c"');
    });

    it('compares a first look against the rendered etag, so a change another caller fetched first still counts', async () => {
        const lastEtag = { current: null as string | null };
        const { d, onHistoryChanged } = makeDeps([]);
        const refresh = vi.fn().mockResolvedValue(ok('current', '"b"', true));
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag, () => '"a"')).toBe(true);
        expect(onHistoryChanged).toHaveBeenCalledTimes(1);
        expect(lastEtag.current).toBe('"b"');
        // Same rendered etag on a later look no longer matters.
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag, () => '"a"')).toBe(false);
    });

    it('notifies on the first successful look after a failed one when there is no rendered etag', async () => {
        const lastEtag: { current: string | null; missedLook?: boolean } = { current: null };
        const { d, onHistoryChanged } = makeDeps([]);
        const refresh = vi.fn()
            .mockResolvedValueOnce({ kind: 'error' })
            .mockResolvedValueOnce(ok('current', '"b"', true))
            .mockResolvedValueOnce(ok('current', '"b"', true));
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag)).toBe(false);
        // The header poll may have imported meanwhile: the page can't tell, so refresh.
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag)).toBe(true);
        expect(await refreshTodayViaDayRefresh(d, refresh, lastEtag)).toBe(false);
        expect(onHistoryChanged).toHaveBeenCalledTimes(1);
    });

        it('changes nothing when Tesla needs reconnecting or the request failed', async () => {
        const lastEtag = { current: '"a"' };
        const { d, onHistoryChanged } = makeDeps([]);
        expect(await refreshTodayViaDayRefresh(d, async () => ({ kind: 'connection-required' }), lastEtag)).toBe(false);
        expect(await refreshTodayViaDayRefresh(d, async () => ({ kind: 'error' }), lastEtag)).toBe(false);
        expect(onHistoryChanged).not.toHaveBeenCalled();
        expect(lastEtag.current).toBe('"a"');
    });
});

describe('changedDaysTouchDate', () => {
    it('matches the viewed day and its neighbours for both ISO timestamps and YYYY-MM-DD', () => {
        expect(changedDaysTouchDate(['2026-11-18T06:00:00.000Z'], '2026-11-18')).toBe(true);
        expect(changedDaysTouchDate(['2026-11-17T06:00:00.000Z'], '2026-11-18')).toBe(true);
        expect(changedDaysTouchDate(['2026-11-18'], '2026-11-18')).toBe(true);
        expect(changedDaysTouchDate(['2026-11-01T05:00:00.000Z'], '2026-11-18')).toBe(false);
        expect(changedDaysTouchDate([], '2026-11-18')).toBe(false);
    });
});
