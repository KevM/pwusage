import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DayRecordJson } from '../day-records';
import type { MobileLivePowerContract } from '../mobile-dashboard-contract';
import { deriveSiteLiveView } from './site-live-view';
import {
    POWER_POLL_INTERVAL_MS,
    SiteStore,
    TODAY_REFRESH_INTERVAL_MS,
    type SiteStoreDeps,
    type SiteStoreInitialData,
} from './site-store';

function dayRecord(day: string, fetchedAt: string): DayRecordJson {
    return { day, dayStart: `${day}T00:00:00.000Z`, status: 'open', final: false, fetchedAt, solarWh: [1], gridWh: [1], loadWh: [1] };
}

function power(at: string, solarPower = 1000): MobileLivePowerContract {
    return {
        version: 1, siteID: 's1',
        live: { solarPower, loadPower: 500, batteryPower: 0, gridPower: -500 },
        stateOfCharge: 60,
        sources: { liveStatusAt: at, stateOfChargeAt: at },
    };
}

function initial(overrides: Partial<SiteStoreInitialData> = {}): SiteStoreInitialData {
    return {
        site: { id: 's1', name: 'Home', timezone: 'UTC', billingStartDay: 1 },
        tariffs: [],
        priorCycle: null,
        today: dayRecord('2026-12-02', '2026-12-02T10:00:00.000Z'),
        todayEtag: '"t1"',
        yesterday: dayRecord('2026-12-01', '2026-12-02T00:10:00.000Z'),
        power: power('2026-12-02T10:00:00.000Z'),
        ...overrides,
    };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function harness(routes: Record<string, () => Response>) {
    let clock = Date.parse('2026-12-02T10:01:00.000Z');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        void init;
        const url = String(input);
        const key = Object.keys(routes).find(k => url.startsWith(k));
        if (!key) throw new Error(`unexpected ${url}`);
        return routes[key]();
    });
    let fire: (() => void) | null = null;
    const stop = vi.fn();
    const startPolling = vi.fn((_source: unknown, f: () => void, _interval: number, immediate: boolean) => {
        fire = f;
        if (immediate) f();
        return stop;
    });
    const deps: Partial<SiteStoreDeps> = {
        fetch: fetchMock as unknown as typeof fetch,
        now: () => clock,
        visibility: () => undefined,
        startPolling,
        hydrationWaitMs: 20,
    };
    const store = new SiteStore('s1', deps);
    return {
        store, fetchMock, startPolling, stop,
        advance: (ms: number) => { clock += ms; },
        fire: () => fire?.(),
        settle: () => new Promise(resolve => setTimeout(resolve, 0)),
    };
}

const refreshUrl = '/api/site/s1/days/today/refresh';
const powerUrl = '/api/site/s1/power?cached=1';

describe('SiteStore', () => {
    let h: ReturnType<typeof harness>;
    beforeEach(() => {
        h = harness({
            [powerUrl]: () => json(power('2026-12-02T10:01:00.000Z', 2000)),
            [refreshUrl]: () => json({ version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"' }),
        });
    });

    it('hydrates from the server render and notifies subscribers', () => {
        const listener = vi.fn();
        h.store.subscribe(listener);
        h.store.hydrate(initial());
        expect(listener).toHaveBeenCalledTimes(1);
        const state = h.store.getState();
        expect(state.hydrated).toBe(true);
        expect(state.today?.day).toBe('2026-12-02');
        expect(state.todayEtag).toBe('"t1"');
        expect(deriveSiteLiveView(state).status).toBe('ready');
    });

    it('keeps fresher polled data over an older render', async () => {
        h.store.hydrate(initial());
        await h.store.refreshPower();
        h.store.hydrate(initial({ power: power('2026-12-02T09:00:00.000Z') }));
        expect(h.store.getState().power?.live.solarPower).toBe(2000);
    });

    it('polls cached power and refreshes today with the held etag only while retained', async () => {
        h.store.hydrate(initial());
        const release = h.store.retain();
        await h.settle();
        expect(h.startPolling).toHaveBeenCalledWith(undefined, expect.any(Function), POWER_POLL_INTERVAL_MS, true);
        expect(h.fetchMock).toHaveBeenCalledWith(powerUrl, expect.anything());
        const refreshCall = h.fetchMock.mock.calls.find(([url]) => String(url) === refreshUrl)!;
        expect(JSON.parse(String(refreshCall[1]?.body))).toEqual({ knownEtag: '"t1"' });
        // Unchanged: the stored day stays.
        expect(h.store.getState().today?.fetchedAt).toBe('2026-12-02T10:00:00.000Z');

        // A minute later only power is due; today waits for its 5-minute cadence.
        h.fetchMock.mockClear();
        h.advance(POWER_POLL_INTERVAL_MS);
        h.fire();
        await h.settle();
        expect(h.fetchMock.mock.calls.map(([url]) => String(url))).toEqual([powerUrl]);

        h.fetchMock.mockClear();
        h.advance(TODAY_REFRESH_INTERVAL_MS);
        h.fire();
        await h.settle();
        expect(h.fetchMock.mock.calls.map(([url]) => String(url)).sort()).toEqual([refreshUrl, powerUrl].sort());

        const second = h.store.retain();
        release();
        expect(h.stop).not.toHaveBeenCalled();
        second();
        expect(h.stop).toHaveBeenCalledTimes(1);
    });

    it('shares one in-flight today refresh and rolls today into yesterday at midnight', async () => {
        h = harness({
            [refreshUrl]: () => json({
                version: 1, timeZone: 'UTC', status: 'changed', unchanged: false,
                day: dayRecord('2026-12-03', '2026-12-03T00:10:00.000Z'), etag: '"t2"',
            }),
        });
        h.store.hydrate(initial());
        const [a, b] = await Promise.all([h.store.refreshToday(), h.store.refreshToday()]);
        expect(a).toBe(b);
        expect(h.fetchMock).toHaveBeenCalledTimes(1);
        const state = h.store.getState();
        expect(state.today?.day).toBe('2026-12-03');
        expect(state.yesterday?.day).toBe('2026-12-02');
        expect(state.todayEtag).toBe('"t2"');
        expect(state.historyStatus).toBe('changed');
    });

    it('holds a cold-load today refresh until hydration so the first request carries the rendered etag', async () => {
        const release = h.store.retain();
        await h.settle();
        // Power goes out at once; today waits for the streamed render.
        expect(h.fetchMock.mock.calls.map(([url]) => String(url))).toEqual([powerUrl]);
        const fromDataSyncer = h.store.refreshToday();
        h.store.hydrate(initial());
        await fromDataSyncer;
        const refreshCalls = h.fetchMock.mock.calls.filter(([url]) => String(url) === refreshUrl);
        expect(refreshCalls).toHaveLength(1);
        expect(JSON.parse(String(refreshCalls[0][1]?.body))).toEqual({ knownEtag: '"t1"' });
        expect(h.store.getState().hydratedTodayEtag).toBe('"t1"');
        release();
    });

    it('stops waiting for hydration when the render brings nothing or takes too long', async () => {
        const pending = h.store.refreshToday();
        h.store.endHydrationWait();
        await pending;
        expect(h.fetchMock).toHaveBeenCalledWith(refreshUrl, expect.anything());

        const slow = harness({ [refreshUrl]: () => json({ version: 1, timeZone: 'UTC', status: 'current', unchanged: false, day: null, etag: null }) });
        await slow.store.refreshToday();
        expect(slow.fetchMock).toHaveBeenCalledTimes(1);
        const refreshCall = slow.fetchMock.mock.calls[0];
        expect(JSON.parse(String(refreshCall[1]?.body)).knownEtag ?? null).toBeNull();
    });

    it('keeps a newer hydrated record over a slower same-day refresh response', async () => {
        let respond!: (r: Response) => void;
        const routes = { [refreshUrl]: () => json({}) };
        h = harness(routes);
        h.fetchMock.mockImplementationOnce(() => new Promise<Response>(r => { respond = r; }));
        h.store.hydrate(initial());
        const pending = h.store.refreshToday();
        await h.settle();
        h.store.hydrate(initial({ today: dayRecord('2026-12-02', '2026-12-02T10:10:00.000Z'), todayEtag: '"t3"' }));
        respond(json({
            version: 1, timeZone: 'UTC', status: 'changed', unchanged: false,
            day: dayRecord('2026-12-02', '2026-12-02T10:05:00.000Z'), etag: '"t2"',
        }));
        await pending;
        expect(h.store.getState().today?.fetchedAt).toBe('2026-12-02T10:10:00.000Z');
        expect(h.store.getState().todayEtag).toBe('"t3"');
    });

    it('does not pin a stale unchanged etag onto a record hydrated mid-request', async () => {
        let respond!: (r: Response) => void;
        h = harness({ [refreshUrl]: () => json({}) });
        h.fetchMock.mockImplementationOnce(() => new Promise<Response>(r => { respond = r; }));
        h.store.hydrate(initial());
        const pending = h.store.refreshToday();
        await h.settle();
        h.store.hydrate(initial({ today: dayRecord('2026-12-02', '2026-12-02T10:10:00.000Z'), todayEtag: '"t3"' }));
        respond(json({ version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"' }));
        await pending;
        expect(h.store.getState().todayEtag).toBe('"t3"');
    });

        it('records Tesla reconnection and keeps stored data', async () => {
        h = harness({
            [powerUrl]: () => json({ code: 'TESLA_CONNECTION_REQUIRED' }, 409),
            [refreshUrl]: () => json({ code: 'TESLA_CONNECTION_REQUIRED' }, 409),
        });
        h.store.hydrate(initial());
        await h.store.refreshPower();
        expect(await h.store.refreshToday()).toEqual({ kind: 'connection-required' });
        const state = h.store.getState();
        expect(state.connectionRequired).toBe(true);
        expect(state.powerError).toBe('connection-required');
        expect(state.power).not.toBeNull();
        expect(state.today).not.toBeNull();
    });

    it('reports unavailable after a failed first power read without data', async () => {
        h = harness({ [powerUrl]: () => json({ error: 'nope' }, 401) });
        expect(deriveSiteLiveView(h.store.getState()).status).toBe('loading');
        await h.store.refreshPower();
        expect(h.store.getState().powerError).toBe('unauthorized');
        expect(deriveSiteLiveView(h.store.getState()).status).toBe('unavailable');
    });
});
