import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DayRecordJson } from '../day-records';
import type { Tariff } from '../db-types';
import type { MobileBillSummary, MobileLivePowerContract } from '../mobile-dashboard-contract';
import type { VisibilitySource } from '../use-visible-polling';
import { deriveSiteLiveView } from './site-live-view';
import {
    POWER_POLL_INTERVAL_MS,
    SiteStore,
    TODAY_REFRESH_INTERVAL_MS,
    type SiteStoreDeps,
    type SiteStoreInitialData,
} from './site-store';

function billSummary(calculatedAt: string, cycleEnd = '2026-12-15T00:00:00.000Z', cost = 12): MobileBillSummary {
    return {
        version: 1,
        site: { id: 's1', name: 'Home', timezone: 'UTC' },
        currentBill: {
            status: 'complete',
            estimatedCost: cost,
            currency: 'USD',
            cycleStart: '2026-11-15T00:00:00.000Z',
            cycleEnd,
            periods: [],
        },
        loadTiming: null,
        sources: { calculatedAt, energyDataThrough: calculatedAt },
    };
}

function touTariffs(): Tariff[] {
    const schedule = (id: number, name: string, fromHour: number, toHour: number) => ({
        id, season_id: 2, name, buy_rate: 0.3, sell_rate: 0.05,
        from_day_of_week: 0, to_day_of_week: 6, from_hour: fromHour, from_minute: 0, to_hour: toHour, to_minute: 0,
    });
    return [{
        id: 1, site_id: 's1', name: 'EV2-A', updated: new Date('2026-01-01'),
        seasons: [{
            id: 2, tariff_id: 1, name: 'All', from_month: 1, from_day: 1, to_month: 12, to_day: 31,
            buy_rate: 0.3, sell_rate: 0.05,
            schedules: [schedule(3, 'Peak', 16, 21), schedule(4, 'Off-Peak', 0, 16), schedule(5, 'Off-Peak', 21, 24)],
        }],
    }] as unknown as Tariff[];
}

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
const billSummaryUrl = '/api/site/s1/bill-summary';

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

    it('immediately checks today on site-local midnight rollover without passing force: true', async () => {
        const calls: Array<{ url: string; body: unknown }> = [];
        let clock = Date.parse('2026-12-02T23:58:00.000Z');
        const store = new SiteStore('s1', {
            fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input);
                const body = init?.body ? JSON.parse(String(init.body)) : undefined;
                calls.push({ url, body });
                if (url === powerUrl) return json(power('2026-12-02T23:58:00.000Z'));
                return json({ version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"' });
            }) as typeof fetch,
            now: () => clock,
            visibility: () => undefined,
            startPolling: (_src, fire) => { fire(); return () => {}; },
            hydrationWaitMs: 20,
        });
        store.hydrate(initial());
        const release = store.retain();
        await h.settle();
        calls.length = 0;

        // Advance only 3 minutes (< 5 min TODAY_REFRESH_INTERVAL_MS), crossing midnight into 2026-12-03.
        clock = Date.parse('2026-12-03T00:01:00.000Z');
        store.tick();
        await h.settle();

        const refreshCalls = calls.filter(c => c.url === refreshUrl);
        expect(refreshCalls).toHaveLength(1);
        expect(refreshCalls[0].body).toEqual({ knownEtag: '"t1"' });
        expect((refreshCalls[0].body as { force?: boolean }).force).toBeUndefined();
        release();
    });

    it('hydrates billSummary, dedupes in-flight refreshes, and keeps last good value on 401/404/5xx', async () => {
        let resolveFetch!: (r: Response) => void;
        const fetchMock = vi.fn(() => new Promise<Response>(r => { resolveFetch = r; }));
        const store = new SiteStore('s1', {
            fetch: fetchMock as unknown as typeof fetch,
            now: () => Date.parse('2026-12-02T10:05:00.000Z'),
            visibility: () => undefined,
            hydrationWaitMs: 20,
        });

        const freshSeed = billSummary('2026-12-02T10:02:00.000Z', '2026-12-15T00:00:00.000Z', 42);
        const olderSeed = billSummary('2026-12-02T10:00:00.000Z', '2026-12-15T00:00:00.000Z', 10);
        store.hydrateBillSummary(freshSeed);
        store.hydrateBillSummary(olderSeed);
        expect(store.getState().billSummary?.currentBill.estimatedCost).toBe(42);

        const p1 = store.refreshBillSummary();
        const p2 = store.refreshBillSummary();
        expect(p1).toBe(p2);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(billSummaryUrl, expect.anything());

        resolveFetch(json(billSummary('2026-12-02T10:05:00.000Z', '2026-12-15T00:00:00.000Z', 55)));
        await p1;
        expect(store.getState().billSummary?.currentBill.estimatedCost).toBe(55);
        expect(store.getState().billSummaryError).toBeNull();

        for (const [status, expectedError] of [[401, 'unauthorized'], [404, 'failed'], [500, 'failed']] as const) {
            fetchMock.mockResolvedValueOnce(json({ error: 'err' }, status));
            await store.refreshBillSummary();
            expect(store.getState().billSummary?.currentBill.estimatedCost).toBe(55);
            expect(store.getState().billSummaryError).toBe(expectedError);
        }
    });

    it('revalidates billSummary on todayEtag change, active-period change, day/cycle rollover, and visibility regain', async () => {
        let clock = Date.parse('2026-12-02T15:58:00.000Z');
        let currentEtag = '"t1"';
        let unchanged = true;
        const currentDay = '2026-12-02';
        let currentCycleEnd = '2026-12-15T00:00:00.000Z';
        let billCalls = 0;
        let visibilityState: DocumentVisibilityState = 'visible';
        const visListeners = new Set<() => void>();
        const visibility: VisibilitySource = {
            get visibilityState() { return visibilityState; },
            addEventListener: (_t, fn) => visListeners.add(fn),
            removeEventListener: (_t, fn) => visListeners.delete(fn),
        };
        let firePoll: () => void = () => {};
        const store = new SiteStore('s1', {
            fetch: (async (input: RequestInfo | URL) => {
                const url = String(input);
                if (url === powerUrl) return json(power(new Date(clock).toISOString()));
                if (url === refreshUrl) {
                    return json({
                        version: 1, timeZone: 'UTC', status: unchanged ? 'current' : 'changed', unchanged,
                        day: unchanged ? null : dayRecord(currentDay, new Date(clock).toISOString()),
                        etag: currentEtag,
                    });
                }
                if (url === billSummaryUrl) {
                    billCalls += 1;
                    return json(billSummary(new Date(clock).toISOString(), currentCycleEnd, 20 + billCalls));
                }
                throw new Error(`unexpected ${url}`);
            }) as typeof fetch,
            now: () => clock,
            visibility: () => visibility,
            startPolling: (_src, fire, _ms, immediate) => {
                firePoll = fire;
                if (immediate) fire();
                return () => {};
            },
            hydrationWaitMs: 20,
        });

        store.hydrate(initial({ tariffs: touTariffs(), today: dayRecord('2026-12-02', '2026-12-02T15:55:00.000Z') }));
        store.hydrateBillSummary(billSummary('2026-12-02T15:55:00.000Z'));
        const release = store.retain({ billSummary: true });
        await h.settle();
        // Cold load already has SSR seed and unchanged etag -> no immediate bill-summary call.
        expect(billCalls).toBe(0);

        // 1. Active-period label changes at 16:00 (Off-Peak -> Peak).
        clock = Date.parse('2026-12-02T16:00:00.000Z');
        firePoll();
        await h.settle();
        expect(billCalls).toBe(1);

        // Next minute in same period, nothing moved -> no call.
        clock = Date.parse('2026-12-02T16:01:00.000Z');
        firePoll();
        await h.settle();
        expect(billCalls).toBe(1);

        // 2. todayEtag moves.
        currentEtag = '"t2"';
        unchanged = false;
        clock = Date.parse('2026-12-02T16:05:00.000Z');
        firePoll();
        await h.settle();
        expect(billCalls).toBe(2);

        // 3. Visibility regained.
        visibilityState = 'hidden';
        for (const fn of visListeners) fn();
        visibilityState = 'visible';
        clock = Date.parse('2026-12-02T16:06:00.000Z');
        for (const fn of visListeners) fn();
        await h.settle();
        expect(billCalls).toBe(3);

        // 4. Day rolls over (before today's first samples arrive, so todayEtag hasn't moved yet).
        unchanged = true;
        clock = Date.parse('2026-12-03T00:01:00.000Z');
        firePoll();
        await h.settle();
        expect(billCalls).toBe(4);

        // 5. Cycle boundary reached (cycleEnd = 2026-12-15T00:00:00Z -> server advances cycleEnd).
        currentCycleEnd = '2027-01-15T00:00:00.000Z';
        clock = Date.parse('2026-12-15T00:00:00.000Z');
        firePoll();
        await h.settle();
        expect(billCalls).toBe(5);

        release();
    });

    it('fetches billSummary when an active subscriber has no SSR seed and retries after transient failure', async () => {
        const h = harness({});
        let clock = Date.parse('2026-12-02T10:00:00.000Z');
        let billCalls = 0;
        let failNext = true;
        let firePoll: () => void = () => {};
        const store = new SiteStore('s1', {
            fetch: (async (input: RequestInfo | URL) => {
                const url = String(input);
                if (url === powerUrl) return json(power('2026-12-02T10:00:00.000Z'));
                if (url === refreshUrl) {
                    return json({ version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"' });
                }
                if (url === billSummaryUrl) {
                    billCalls += 1;
                    if (failNext) return new Response('error', { status: 500 });
                    return json(billSummary('2026-12-02T10:01:00.000Z', '2026-12-15T00:00:00.000Z', 42));
                }
                throw new Error(`unexpected ${url}`);
            }) as typeof fetch,
            now: () => clock,
            visibility: () => undefined,
            startPolling: (_src, fire, _ms, immediate) => {
                firePoll = fire;
                if (immediate) fire();
                return () => {};
            },
            hydrationWaitMs: 20,
        });

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        store.hydrate(initial());
        // No hydrateBillSummary call — simulates failed SSR readCurrentBilling.
        const release = store.retain({ billSummary: true });
        await h.settle();

        expect(billCalls).toBe(1);
        expect(store.getState().billSummary).toBeNull();
        expect(store.getState().billSummaryError).toBe('failed');

        // Next tick retries while billSummary is still missing and succeeds.
        failNext = false;
        clock += 60_000;
        firePoll();
        await h.settle();

        expect(billCalls).toBe(2);
        expect(store.getState().billSummary?.currentBill.estimatedCost).toBe(42);
        expect(store.getState().billSummaryError).toBeNull();

        // Subsequent tick with no change does not refetch again.
        clock += 60_000;
        firePoll();
        await h.settle();
        expect(billCalls).toBe(2);

        release();
        warn.mockRestore();
    });
});
