import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

const m = vi.hoisted(() => ({
    loadAuthorizedStore: vi.fn(),
    readCurrentBilling: vi.fn(),
    getSite: vi.fn(),
    getActiveHold: vi.fn(),
    getLatestCancelledUnacked: vi.fn(),
    getSolarForecast: vi.fn(),
    getRaw: vi.fn(),
    getLatest: vi.fn(),
    teslaLive: vi.fn(),
    reauth: vi.fn(),
    verifyAccess: vi.fn(),
}));

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: m.verifyAccess, getCurrentUser: async () => ({ id: 'u1' }) }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: m.reauth }));
vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSite = m.getSite;
    },
}));
vi.mock('@/lib/battery-hold-repo', () => ({
    BatteryHoldRepo: class {
        getActiveHold = m.getActiveHold;
        getLatestCancelledUnacked = m.getLatestCancelledUnacked;
    },
}));
vi.mock('@/lib/site-store/load-site-store-initial', () => ({
    loadAuthorizedSiteStoreData: m.loadAuthorizedStore,
}));
vi.mock('@/lib/current-billing-service', () => ({
    readCurrentBilling: m.readCurrentBilling,
}));
vi.mock('@/lib/solar-forecast-service', () => ({
    getSolarForecastForSite: m.getSolarForecast,
}));
vi.mock('@/lib/energy-repo-factory', () => ({
    createEnergyRepo: () => ({
        getRawEnergyData: m.getRaw,
        getLatestEnergyData: m.getLatest,
        getCycleAndTodayTotals: async () => ({ cycle: [], today: [] }),
        getUsageByTOU: async () => [],
    }),
}));
vi.mock('@/lib/today-refresh', () => ({ refreshTodayData: m.teslaLive, refreshLiveStatus: m.teslaLive }));
vi.mock('@/components/site/live/LiveDetailClient', () => ({
    LiveDetailClient: function LiveDetailClient() { return null; },
}));
vi.mock('@/components/PageBreadcrumbs', () => ({ PageBreadcrumbs: () => null }));

import { renderToStaticMarkup } from 'react-dom/server';
import { SignInRequired } from '@/components/auth/SignInRequired';
import SiteLivePage from './page';

type Element = ReactElement<{ children?: ReactNode; [key: string]: unknown }>;

function find(node: ReactNode, name: string): Element | null {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
        for (const child of node) { const f = find(child, name); if (f) return f; }
        return null;
    }
    if (!('props' in node)) return null;
    const element = node as Element;
    const type = element.type as { name?: string } | string | symbol;
    if ((typeof type === 'function' && type.name === name) || (typeof type === 'symbol' && type.description === name)) return element;
    return find(element.props.children as ReactNode, name);
}

const site = { id: 's1', name: 'Home', timezone: 'UTC', billing_start_day: 1, tariffs: [], sankey_renderer: 'direct' };

describe('Live page', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        m.reauth.mockResolvedValue(null);
        m.verifyAccess.mockResolvedValue(true);
        m.getSite.mockResolvedValue(site);
        m.getActiveHold.mockResolvedValue(null);
        m.getLatestCancelledUnacked.mockResolvedValue(null);
        m.getSolarForecast.mockResolvedValue({ status: 'none' });
        m.loadAuthorizedStore.mockResolvedValue({
            site: { id: 's1', name: 'Home', timezone: 'UTC', billingStartDay: 1, sankeyRenderer: 'direct' },
            tariffs: [],
            priorCycle: null,
            today: {
                day: '2026-12-02',
                dayStart: '2026-12-02T00:00:00.000Z',
                status: 'open',
                final: false,
                fetchedAt: '2026-12-02T10:00:00.000Z',
                solarWh: [100],
                loadWh: [50],
                gridWh: [-50],
                batteryWh: [0],
                batterySoc: [80],
            },
            todayEtag: '"t1"',
            yesterday: null,
            power: null,
        });
        m.readCurrentBilling.mockResolvedValue({
            status: 'current',
            summary: {
                version: 1,
                site: { id: 's1', name: 'Home', timezone: 'UTC' },
                currentBill: { status: 'complete', estimatedCost: 0, currency: 'USD', cycleStart: '', cycleEnd: '', periods: [] },
                loadTiming: null,
                sources: { calculatedAt: '2026-12-02T10:00:00.000Z', energyDataThrough: null },
            },
            energyDataThrough: null,
        });
    });
    afterEach(() => vi.useRealTimers());

    it('streams breadcrumbs/header outside Suspense and reads store + billing seeds without calling Tesla or raw rows', async () => {
        const tree = await SiteLivePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) });

        expect(find(tree as ReactNode, 'PageBreadcrumbs')).not.toBeNull();
        expect(find(tree as ReactNode, 'PageHeader')).not.toBeNull();
        const boundary = find(tree as ReactNode, 'react.suspense');
        expect(boundary).not.toBeNull();
        // Page shell resolves before the Suspense child awaits store/billing reads.
        expect(m.loadAuthorizedStore).not.toHaveBeenCalled();

        const content = find(boundary!.props.children as ReactNode, 'LiveDetailContent')!;
        const clientTree = await (content.type as (p: unknown) => Promise<Element>)(content.props);
        expect(clientTree.props.siteId).toBe('s1');
        expect(clientTree.props.initialStore).toBeTruthy();
        expect(clientTree.props.billSummarySeed).toBeTruthy();

        expect(m.loadAuthorizedStore).toHaveBeenCalledWith('s1');
        expect(m.readCurrentBilling).toHaveBeenCalledWith('s1', {
            includeOutlook: false,
            includeLoadTimingTimeline: false,
        });
        expect(m.getSolarForecast).toHaveBeenCalledWith(site, expect.objectContaining({ allowBlockingRefresh: false }));
        expect(m.teslaLive).not.toHaveBeenCalled();
        expect(m.getRaw).not.toHaveBeenCalled();
        expect(m.getLatest).not.toHaveBeenCalled();
    });

    it('seeds latestStoredReading from getLatestEnergyData only when today and yesterday are both absent', async () => {
        m.loadAuthorizedStore.mockResolvedValueOnce({
            site: { id: 's1', name: 'Home', timezone: 'UTC', billingStartDay: 1, sankeyRenderer: 'direct' },
            tariffs: [],
            priorCycle: null,
            today: null,
            todayEtag: null,
            yesterday: null,
            power: null,
        });
        m.getLatest.mockResolvedValueOnce({
            timestamp: new Date('2026-11-20T18:30:00.000Z'),
            solarPower: 150,
            loadPower: 75,
            gridPower: -75,
            batteryPower: 25,
            batterySoc: 62,
        });

        const tree = await SiteLivePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) });
        const boundary = find(tree as ReactNode, 'react.suspense')!;
        const content = find(boundary.props.children as ReactNode, 'LiveDetailContent')!;
        const clientTree = await (content.type as (p: unknown) => Promise<Element>)(content.props);

        expect(m.getLatest).toHaveBeenCalledWith('s1', expect.any(Date));
        expect(clientTree.props.latestStoredReading).toEqual({
            timestamp: '2026-11-20T18:30:00.000Z',
            solarPower: 1800,
            loadPower: 900,
            gridPower: -900,
            batteryPower: 300,
            batterySoc: 62,
        });
    });

    it.each(['signed-out', 'session-expired', 'tesla-reconnect'] as const)('shows the %s sign-in screen before any site access check', async (reason) => {
        m.reauth.mockResolvedValue(reason);
        const tree = await SiteLivePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({ action: 'charge' }) });
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason, callbackPath: '/site/s1/live?action=charge' } });
        expect(m.verifyAccess).not.toHaveBeenCalled();
        expect(m.loadAuthorizedStore).not.toHaveBeenCalled();
    });

    it('renders Access denied for a signed-in viewer without access to the site', async () => {
        m.verifyAccess.mockResolvedValue(false);
        const html = renderToStaticMarkup(await SiteLivePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) }));
        expect(html).toContain('Access denied');
        expect(html).not.toContain('Sign in with Tesla');
    });

    it('renders Site not found when the site does not exist', async () => {
        m.getSite.mockResolvedValue(null);
        const html = renderToStaticMarkup(await SiteLivePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) }));
        expect(html).toContain('Site not found');
    });
});
