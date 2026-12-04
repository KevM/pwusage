// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MobileBillSummary, MobileLivePowerContract } from '@/lib/mobile-dashboard-contract';
import { getSiteStore, resetSiteStoresForTests, type SiteStoreInitialData } from '@/lib/site-store/site-store';
import { LiveDetailClient } from './LiveDetailClient';

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
    useRouter: () => ({ refresh: nav.refresh }),
    useSearchParams: () => new URLSearchParams(),
}));

const nowIso = '2026-12-02T10:00:00.000Z';

const powerSeed: MobileLivePowerContract = {
    version: 1,
    siteID: 's1',
    live: { solarPower: 2500, loadPower: 900, batteryPower: 0, gridPower: -1600 },
    stateOfCharge: 78,
    sources: { liveStatusAt: '2026-12-02T09:59:00.000Z', stateOfChargeAt: '2026-12-02T09:59:00.000Z' },
};

const initialStore: SiteStoreInitialData = {
    site: { id: 's1', name: 'Test Site', timezone: 'UTC', billingStartDay: 1, sankeyRenderer: 'direct' },
    tariffs: [],
    priorCycle: null,
    today: {
        day: '2026-12-02',
        dayStart: '2026-12-02T00:00:00.000Z',
        status: 'open',
        final: false,
        fetchedAt: '2026-12-02T09:55:00.000Z',
        solarWh: [120, 120],
        loadWh: [50, 50],
        gridWh: [-70, -70],
        batteryWh: [0, 0],
        batterySoc: [77, 78],
    },
    todayEtag: '"t1"',
    yesterday: null,
    power: powerSeed,
};

const billSummarySeed: MobileBillSummary = {
    version: 1,
    site: { id: 's1', name: 'Test Site', timezone: 'UTC' },
    currentBill: {
        status: 'complete',
        estimatedCost: 10,
        currency: 'USD',
        cycleStart: '2026-12-01T00:00:00.000Z',
        cycleEnd: '2027-01-01T00:00:00.000Z',
        periods: [],
    },
    loadTiming: null,
    sources: { calculatedAt: nowIso, energyDataThrough: nowIso },
};

describe('LiveDetailClient', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(nowIso));
        resetSiteStoresForTests();
    });
    afterEach(() => {
        vi.useRealTimers();
        cleanup();
        vi.unstubAllGlobals();
        resetSiteStoresForTests();
    });

    it('hydrates the store, clears Checking Tesla after power settles, and keeps stored data on 409 reconnect', async () => {
        let resolvePower!: (r: Response) => void;
        vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/power?cached=1')) {
                return new Promise<Response>(r => { resolvePower = r; });
            }
            return Promise.resolve(new Response(JSON.stringify({
                version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"',
            }), { status: 200 }));
        }));

        render(
            <LiveDetailClient
                siteId="s1"
                initialStore={initialStore}
                fallbackStore={initialStore}
                billSummarySeed={billSummarySeed}
                nowIso={nowIso}
                batteryHold={null}
                batteryNotice={null}
            />,
        );

        expect(screen.getByText(/Readings as of 9:59 AM\./)).toBeTruthy();
        expect(screen.getByText(/Checking Tesla for newer readings\./)).toBeTruthy();

        await act(async () => {
            resolvePower(new Response(JSON.stringify({ code: 'TESLA_CONNECTION_REQUIRED' }), { status: 409 }));
        });

        await waitFor(() => {
            expect(screen.queryByText(/Checking Tesla for newer readings\./)).toBeNull();
        });
        expect(screen.getByText('Reconnect Tesla to update your data.')).toBeTruthy();
        expect(screen.getByText(/Today so far/)).toBeTruthy();
        expect(screen.getByText('78%')).toBeTruthy();
    });

    it('calls router.refresh() once on 401 unauthorized', async () => {
        vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/power?cached=1')) {
                return Promise.resolve(new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }));
            }
            return Promise.resolve(new Response(JSON.stringify({
                version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"',
            }), { status: 200 }));
        }));

        render(
            <LiveDetailClient
                siteId="s1"
                initialStore={initialStore}
                fallbackStore={initialStore}
                billSummarySeed={billSummarySeed}
                nowIso={nowIso}
                batteryHold={null}
                batteryNotice={null}
            />,
        );

        await waitFor(() => {
            expect(nav.refresh).toHaveBeenCalledTimes(1);
        });

        // A subsequent store update while still unauthorized does not re-trigger router.refresh().
        await act(async () => {
            await getSiteStore('s1').refreshPower();
        });
        expect(nav.refresh).toHaveBeenCalledTimes(1);
    });

    it('fetches bill-summary when SSR billSummarySeed is null', async () => {
        const fetchMock = vi.fn((input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/power?cached=1')) {
                return Promise.resolve(new Response(JSON.stringify(powerSeed), { status: 200 }));
            }
            if (url.includes('/bill-summary')) {
                return Promise.resolve(new Response(JSON.stringify(billSummarySeed), { status: 200 }));
            }
            return Promise.resolve(new Response(JSON.stringify({
                version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"',
            }), { status: 200 }));
        });
        vi.stubGlobal('fetch', fetchMock);

        render(
            <LiveDetailClient
                siteId="s1"
                initialStore={initialStore}
                fallbackStore={initialStore}
                billSummarySeed={null}
                nowIso={nowIso}
                batteryHold={null}
                batteryNotice={null}
            />,
        );

        await waitFor(() => {
            expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/bill-summary'))).toBe(true);
        });
        await waitFor(() => {
            expect(getSiteStore('s1').getState().billSummary).toEqual(billSummarySeed);
        });
    });

    it('revalidates Battery Saver state via GET /battery-hold on visibility regain', async () => {
        const fetchMock = vi.fn((input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/power?cached=1')) {
                return Promise.resolve(new Response(JSON.stringify(powerSeed), { status: 200 }));
            }
            if (url.includes('/battery-hold')) {
                return Promise.resolve(new Response(JSON.stringify({
                    hold: null,
                    notice: { target_reserve: 80, cancelled_observed_reserve: 65 },
                }), { status: 200 }));
            }
            return Promise.resolve(new Response(JSON.stringify({
                version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"',
            }), { status: 200 }));
        });
        vi.stubGlobal('fetch', fetchMock);

        render(
            <LiveDetailClient
                siteId="s1"
                initialStore={initialStore}
                fallbackStore={initialStore}
                billSummarySeed={billSummarySeed}
                nowIso={nowIso}
                batteryHold={{
                    mode: 'timer',
                    target_reserve: 80,
                    original_reserve: 20,
                    created_at: '2026-12-02T09:00:00.000Z',
                    safety_expires_at: '2026-12-02T11:00:00.000Z',
                }}
                batteryNotice={null}
            />,
        );

        // Initially shows active Battery Saver restore control.
        expect(screen.getByRole('button', { name: /Turn off Battery Saver/i })).toBeTruthy();

        // Tab regains visibility -> revalidates /battery-hold and reflects background restore + notice.
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
        });

        await waitFor(() => {
            expect(screen.queryByRole('button', { name: /Turn off Battery Saver/i })).toBeNull();
        });
        expect(screen.getByText(/Battery Saver stopped\. Your reserve was changed outside pwusage to 65%/)).toBeTruthy();
    });

    it('calls router.refresh() once on site-local midnight rollover to refresh effective tariffs and forecast', async () => {
        vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/power?cached=1')) {
                return Promise.resolve(new Response(JSON.stringify(powerSeed), { status: 200 }));
            }
            return Promise.resolve(new Response(JSON.stringify({
                version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"',
            }), { status: 200 }));
        }));

        render(
            <LiveDetailClient
                siteId="s1"
                initialStore={initialStore}
                fallbackStore={initialStore}
                billSummarySeed={billSummarySeed}
                nowIso={nowIso}
                batteryHold={null}
                batteryNotice={null}
                solarForecast={{ intervals: [], attribution: { label: 'Open-Meteo', url: 'https://open-meteo.com' } }}
            />,
        );

        await waitFor(() => {
            expect(getSiteStore('s1').getState().powerSettled).toBe(true);
        });
        expect(nav.refresh).not.toHaveBeenCalled();

        // Advance past site-local midnight and trigger a store update so view.now moves to 2026-12-03.
        vi.setSystemTime(new Date('2026-12-03T00:01:00.000Z'));
        await act(async () => {
            await getSiteStore('s1').refreshPower();
        });

        await waitFor(() => {
            expect(nav.refresh).toHaveBeenCalledTimes(1);
        });

        // A second update on the same rolled-over day does not repeat router.refresh().
        await act(async () => {
            await getSiteStore('s1').refreshPower();
        });
        expect(nav.refresh).toHaveBeenCalledTimes(1);
    });

    it('retries once when SSR solarForecast is null and refreshes an existing forecast after 60 minutes', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('/power?cached=1')) {
                return Promise.resolve(new Response(JSON.stringify(powerSeed), { status: 200 }));
            }
            return Promise.resolve(new Response(JSON.stringify({
                version: 1, timeZone: 'UTC', status: 'current', unchanged: true, day: null, etag: '"t1"',
            }), { status: 200 }));
        }));

        const { rerender } = render(
            <LiveDetailClient
                siteId="s1"
                initialStore={initialStore}
                fallbackStore={initialStore}
                billSummarySeed={billSummarySeed}
                nowIso={nowIso}
                batteryHold={null}
                batteryNotice={null}
                solarForecast={null}
            />,
        );

        expect(nav.refresh).not.toHaveBeenCalled();
        await act(async () => {
            vi.advanceTimersByTime(15_000);
        });
        expect(nav.refresh).toHaveBeenCalledTimes(1);

        // Once the server supplies a forecast, hourly visibility regain refreshes stale corrections.
        const nextIso = '2026-12-02T10:00:15.000Z';
        rerender(
            <LiveDetailClient
                siteId="s1"
                initialStore={initialStore}
                fallbackStore={initialStore}
                billSummarySeed={billSummarySeed}
                nowIso={nextIso}
                batteryHold={null}
                batteryNotice={null}
                solarForecast={{ intervals: [], attribution: { label: 'Open-Meteo', url: 'https://open-meteo.com' } }}
            />,
        );

        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        vi.setSystemTime(new Date('2026-12-02T11:05:00.000Z'));
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(nav.refresh).toHaveBeenCalledTimes(2);
    });
});
