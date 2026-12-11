import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

const {
    loadMock,
    memberEmailsMock,
    timelineMock,
    currentUserMock,
    connectionMock,
    warmWasmMock,
    loadBillOutlookMock,
    getSolarForecastMock,
    evaluateSmartShiftMock,
    reauthMock,
    readCurrentBillingMock,
    getEvForecastMock,
    jobCookies,
} = vi.hoisted(() => ({
    loadMock: vi.fn(),
    memberEmailsMock: vi.fn(),
    timelineMock: vi.fn(),
    currentUserMock: vi.fn(),
    connectionMock: vi.fn(),
    warmWasmMock: vi.fn(),
    loadBillOutlookMock: vi.fn(),
    getSolarForecastMock: vi.fn(),
    evaluateSmartShiftMock: vi.fn(),
    reauthMock: vi.fn(),
    readCurrentBillingMock: vi.fn(),
    getEvForecastMock: vi.fn(),
    // Smart Shift pick cookies by name; every other cookie reads as a session token.
    jobCookies: {} as Record<string, string>,
}));

vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => {
            if (name.startsWith('smart_shift_job_')) return name in jobCookies ? { value: jobCookies[name] } : undefined;
            return { value: 'token' };
        },
    }),
}));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class {} }));
vi.mock('@/lib/site-service', () => ({ SiteService: class { loadSitePageData = loadMock; } }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getSiteMemberEmails = memberEmailsMock; } }));
vi.mock('@/lib/tariff-timeline-repo', () => ({ TariffTimelineRepo: class { getTimeline = timelineMock; } }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: currentUserMock }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: reauthMock }));
vi.mock('@/lib/tesla-client-factory', () => ({ getSiteConnectionTokens: connectionMock }));
vi.mock('@/lib/tesla-refresh-outcome', () => ({ requiresTeslaReconnect: () => false }));
vi.mock('@/lib/pwusage-core-wasm', () => ({ warmPWUsageCoreWasm: warmWasmMock }));
vi.mock('@/lib/bill-outlook-service', () => ({ loadBillOutlookViewModel: loadBillOutlookMock }));
vi.mock('@/lib/solar-forecast-service', () => ({ getSolarForecastForSite: getSolarForecastMock }));
vi.mock('@/lib/smart-shift-service', () => ({ evaluateSmartShiftForSite: evaluateSmartShiftMock }));
vi.mock('@/lib/current-billing-service', () => ({ readCurrentBilling: readCurrentBillingMock }));
vi.mock('@/lib/ev-calendar/ev-calendar-forecast-service', () => ({
    getEvCalendarForecastForSite: getEvForecastMock,
    EV_FORECAST_BILLING_OPTIONS: { includeOutlook: false, includeLoadTimingTimeline: true, loadTimingHorizonDays: 11, refreshStale: false },
}));
// Client components are opaque here: the test inspects which one the page chose.
vi.mock('@/components/site/SiteTabPanels', () => ({
    LazyHistoryTab: function LazyHistoryTab() { return null; },
    LazySettingsView: function LazySettingsView() { return null; },
    LazySmartShiftView: function LazySmartShiftView() { return null; },
}));
vi.mock('@/components/site/SiteTabs', () => ({ SiteTabs: function SiteTabs() { return null; } }));
vi.mock('@/components/site/SolarOnboardingBanner', () => ({ SolarOnboardingBanner: function SolarOnboardingBanner() { return null; } }));
vi.mock('@/components/site/EstimatedBillView', () => ({ EstimatedBillView: function EstimatedBillView() { return null; } }));
vi.mock('@/components/BillSummary', () => ({ BillSummary: () => null }));
vi.mock('@/components/BillDateNav', () => ({ BillDateNav: () => null }));
vi.mock('@/components/DataSyncer', () => ({ DataSyncer: () => null }));
vi.mock('@/components/SiteSetup', () => ({ SiteSetup: () => null }));

import { renderToStaticMarkup } from 'react-dom/server';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { smartShiftJobCookieName } from '@/lib/smart-shift-job-pick';
import SitePage, { maxDuration } from './page';

function readyResult(view: string) {
    return {
        status: 'ready',
        site: { id: 's1', name: 'Home', timezone: 'UTC', timezone_display_mode: 'SITE', installed: new Date('2023-11-14T17:09:47Z'), tariffs: [] },
        installation: undefined,
        installations: view === 'settings' ? [] : null,
        billingDay: 1, prevDateStr: '2026-10-01', nextDateStr: '2026-12-01', isCurrentPeriod: true,
        dateRangeLabel: 'Nov 1 - Dec 1, 2026', currentMonthVal: '2026-11', fullBillDateStr: '2026-11-01',
        usage: view === 'bill' ? [] : null, historyRevision: view === 'bill' ? 'rev-1' : null, activeTariffId: undefined, activeTouName: undefined,
        currencySymbol: '$', dateStr: '2026-11-19',
        start: new Date('2026-11-01T00:00:00Z'), end: new Date('2026-12-01T00:00:00Z'), refDate: new Date('2026-11-19T00:00:00Z'),
    };
}

type Element = ReactElement<{ children?: ReactNode; activeTab?: string }>;

function findByName(node: ReactNode, name: string): Element | null {
    if (!node || typeof node !== 'object' || !('props' in node)) return null;
    const element = node as Element;
    if (typeof element.type === 'function' && element.type.name === name) return element;
    const children = element.props.children;
    for (const child of Array.isArray(children) ? children : [children]) {
        const found = findByName(child as ReactNode, name);
        if (found) return found;
    }
    return null;
}

/** The SiteTabs element in the page tree, and the single panel it holds. */
function findTabs(node: ReactNode): Element | null {
    if (!node || typeof node !== 'object' || !('props' in node)) return null;
    const element = node as Element;
    if (typeof element.type === 'function' && element.type.name === 'SiteTabs') return element;
    const children = element.props.children;
    for (const child of Array.isArray(children) ? children : [children]) {
        const found = findTabs(child as ReactNode);
        if (found) return found;
    }
    return null;
}

async function render(view?: string, section?: string, date?: string) {
    loadMock.mockResolvedValue(
        readyResult(view === 'history' || view === 'settings' || view === 'smart-shift' ? view : 'bill'),
    );
    const tree = await SitePage({
        params: Promise.resolve({ id: 's1' }),
        searchParams: Promise.resolve({
            ...(view ? { view } : {}),
            ...(section ? { section } : {}),
            ...(date ? { date } : {}),
        }),
    });
    const tabs = findTabs(tree as ReactNode);
    const dataSyncer = findByName(tree as ReactNode, 'DataSyncer');
    const panel = tabs?.props.children as ReactElement | undefined;
    return { tabs, dataSyncer, panel, panelProps: panel?.props, panelName: (panel?.type as { name?: string } | undefined)?.name };
}

describe('site page route config', () => {
    it('allows the Hobby maximum so cold Smart Shift renders outlive the 10 s project default', () => {
        expect(maxDuration).toBe(60);
    });
});

describe('site page tabs', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        for (const name of Object.keys(jobCookies)) delete jobCookies[name];
        reauthMock.mockResolvedValue(null);
        connectionMock.mockResolvedValue({ refresh_token: 'r' });
        memberEmailsMock.mockResolvedValue(['a@example.com']);
        currentUserMock.mockResolvedValue({ id: 'u1' });
        timelineMock.mockResolvedValue(null);
        loadBillOutlookMock.mockResolvedValue({ siteId: 's1' });
        getSolarForecastMock.mockResolvedValue({ status: 'none' });
        readCurrentBillingMock.mockResolvedValue({ status: 'not-found' });
        getEvForecastMock.mockResolvedValue(null);
        evaluateSmartShiftMock.mockResolvedValue({
            state: 'no-jobs',
            site: { id: 's1', name: 'Home', timezone: 'UTC' },
            currencyCode: 'USD',
            nowSec: 1000,
            billingCycleEndSec: 2000,
            balanceSourceTimeSec: null,
            minorUnit: 0.01,
            jobs: [],
            selectedJobId: null,
            timing: null,
            evaluations: [],
            unavailableReason: null,
            usesSolar: false,
            solarAttribution: null,
            forecastStatus: 'none',
            forecastFetchedAtSec: null,
            energyDataThrough: null,
            calculatedAt: '2026-11-19T00:00:00Z',
        });
    });

    it('a default visit warms Wasm and renders the bill with no Settings or Smart Shift reads', async () => {
        const { tabs, panelName } = await render();
        expect(warmWasmMock).toHaveBeenCalledTimes(1);
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'bill' });
        expect(tabs?.props.activeTab).toBe('bill');
        expect(panelName).toBe('EstimatedBillView');
        const { dataSyncer } = await render();
        expect(dataSyncer?.props).toMatchObject({ refreshPage: true });
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
        expect(currentUserMock).not.toHaveBeenCalled();
        expect(evaluateSmartShiftMock).not.toHaveBeenCalled();
    });

    it('current cycle with outlook loads BillOutlookViewModel without double-reading usage', async () => {
        const forecastIntervals = [{ periodStart: 1000, periodEnd: 4600, powerKw: 2.5 }];
        const forecastAttribution = { label: 'Forecast by Open-Meteo.', url: 'https://open-meteo.com/' };
        getSolarForecastMock.mockResolvedValue({
            status: 'ready',
            intervals: forecastIntervals,
            fetchedAtSec: 1000,
            attribution: forecastAttribution,
        });
        loadMock.mockResolvedValue({
            ...readyResult('bill'),
            outlook: {
                points: [],
                observedThrough: '2026-11-19T00:00:00Z',
                complete: true,
                tariffTimeline: [],
            },
            billingStatus: 'complete',
        });
        const tree = await SitePage({
            params: Promise.resolve({ id: 's1' }),
            searchParams: Promise.resolve({}),
        });
        const tabs = findTabs(tree as ReactNode);
        const panel = tabs?.props.children as ReactElement<{ outlookModel?: unknown }>;
        expect(warmWasmMock).toHaveBeenCalledTimes(1);
        expect(getSolarForecastMock).toHaveBeenCalledTimes(1);
        expect(loadBillOutlookMock).toHaveBeenCalledWith(
            expect.objectContaining({
                solarForecast: { intervals: forecastIntervals, attribution: forecastAttribution },
            }),
        );
        expect(panel.props.outlookModel).toEqual({ siteId: 's1' });
    });

    it('past cycle (?date=...) skips Wasm warmup, solar forecast, and BillOutlookViewModel', async () => {
        loadMock.mockResolvedValue({
            ...readyResult('bill'),
            isCurrentPeriod: false,
            outlook: null,
        });
        const tree = await SitePage({
            params: Promise.resolve({ id: 's1' }),
            searchParams: Promise.resolve({ date: '2026-10-01' }),
        });
        const tabs = findTabs(tree as ReactNode);
        const panel = tabs?.props.children as ReactElement<{ outlookModel?: unknown }>;
        expect(warmWasmMock).not.toHaveBeenCalled();
        expect(getSolarForecastMock).not.toHaveBeenCalled();
        expect(loadBillOutlookMock).not.toHaveBeenCalled();
        expect(panel.props.outlookModel).toBeNull();
    });

    it('an unknown view falls back to the bill', async () => {
        const { tabs } = await render('nonsense');
        expect(tabs?.props.activeTab).toBe('bill');
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'bill' });
    });

    it('history renders the lazily loaded chart and no Settings reads', async () => {
        const { tabs, panelName, panelProps } = await render('history');
        expect(tabs?.props.activeTab).toBe('history');
        expect(panelName).toBe('LazyHistoryTab');
        expect(panelProps).toMatchObject({ earliestDate: '2023-11-14' });
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('the Settings overview skips section-specific reads', async () => {
        const { panelName, panelProps } = await render('settings');
        expect(panelName).toBe('LazySettingsView');
        expect(panelProps).toMatchObject({ section: null });
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'settings', settingsSection: null });
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('People reads only member emails', async () => {
        const { panelProps } = await render('settings', 'people');
        expect(panelProps).toMatchObject({ section: 'people', memberEmails: ['a@example.com'] });
        expect(memberEmailsMock).toHaveBeenCalledWith('s1');
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('Billing reads its rate plan timeline and skips member emails', async () => {
        const { panelProps } = await render('settings', 'billing');
        expect(panelProps).toMatchObject({ section: 'billing' });
        expect(timelineMock).toHaveBeenCalledWith('s1', 'u1');
        expect(memberEmailsMock).not.toHaveBeenCalled();
    });

    it('Connections requests TRMNL installations from the site service', async () => {
        const { panelProps } = await render('settings', 'connections');
        expect(panelProps).toMatchObject({ section: 'connections' });
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'settings', settingsSection: 'connections' });
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('an unknown settings section opens the overview', async () => {
        const { panelProps } = await render('settings', 'nonsense');
        expect(panelProps).toMatchObject({ section: null });
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('smart-shift warms Wasm, renders LazySmartShiftView, disables DataSyncer page refresh, and skips Bill and Settings queries', async () => {
        const { tabs, dataSyncer, panelName } = await render('smart-shift');
        expect(tabs?.props.activeTab).toBe('smart-shift');
        expect(panelName).toBe('LazySmartShiftView');
        expect(dataSyncer?.props).toMatchObject({ refreshPage: false });
        expect(warmWasmMock).toHaveBeenCalledTimes(1);
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'smart-shift' });
        expect(evaluateSmartShiftMock).toHaveBeenCalledTimes(1);
        expect(loadBillOutlookMock).not.toHaveBeenCalled();
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('smart-shift reads the bill once and shares it with the Smart Shift and EV forecast reads', async () => {
        await render('smart-shift');
        expect(readCurrentBillingMock).toHaveBeenCalledTimes(1);
        expect(readCurrentBillingMock).toHaveBeenCalledWith('s1', expect.objectContaining({ loadTimingHorizonDays: 11 }));
        const smartShiftBilling = evaluateSmartShiftMock.mock.calls[0][1].billing;
        expect(smartShiftBilling).toBeInstanceOf(Promise);
        expect(getEvForecastMock.mock.calls[0][1].billing).toBe(smartShiftBilling);
    });

    it("smart-shift passes this browser's job pick cookie to the evaluation", async () => {
        jobCookies[smartShiftJobCookieName('s1')] = 'job b';
        await render('smart-shift');
        expect(evaluateSmartShiftMock).toHaveBeenCalledWith('s1', expect.objectContaining({ jobPick: 'job b' }));
    });

    it('smart-shift passes no pick when the browser has no cookie', async () => {
        await render('smart-shift');
        expect(evaluateSmartShiftMock).toHaveBeenCalledWith('s1', expect.objectContaining({ jobPick: null }));
    });
});

describe('site page sign-in', () => {
    const pageProps = (query: Record<string, string>) => ({
        params: Promise.resolve({ id: 'abc' }),
        searchParams: Promise.resolve(query),
    });

    beforeEach(() => {
        vi.clearAllMocks();
        reauthMock.mockResolvedValue(null);
    });

    it.each(['signed-out', 'session-expired', 'tesla-reconnect'] as const)(
        'shows the %s sign-in screen before loading site data, keeping the query in the callback',
        async (reason) => {
            reauthMock.mockResolvedValue(reason);
            const tree = await SitePage(pageProps({ view: 'bill', date: '2026-11-01' }));
            expect(tree).toMatchObject({
                type: SignInRequired,
                props: { reason, callbackPath: '/site/abc?view=bill&date=2026-11-01' },
            });
            expect(loadMock).not.toHaveBeenCalled();
        },
    );

    it('renders Access denied for a signed-in viewer without site access', async () => {
        loadMock.mockResolvedValue({ status: 'unauthorized' });
        const html = renderToStaticMarkup(await SitePage(pageProps({})));
        expect(html).toContain('Access denied');
        expect(html).not.toContain('Sign in with Tesla');
    });

    it('shows the shared sign-in screen when the viewer\'s own connection fails after a healthy check', async () => {
        reauthMock.mockResolvedValueOnce(null).mockResolvedValueOnce('tesla-reconnect');
        loadMock.mockResolvedValue({ status: 'auth-failure' });
        const tree = await SitePage(pageProps({ view: 'history' }));
        expect(reauthMock).toHaveBeenCalledTimes(2);
        expect(tree).toMatchObject({
            type: SignInRequired,
            props: { reason: 'tesla-reconnect', callbackPath: '/site/abc?view=history' },
        });
    });

    it('keeps a site-specific connection error, not a relink prompt, for a healthy viewer', async () => {
        loadMock.mockResolvedValue({ status: 'auth-failure' });
        const html = renderToStaticMarkup(await SitePage(pageProps({})));
        expect(html).toContain('Tesla connection unavailable');
        expect(html).toContain('Ask the person who connected it, or the site owner, to sign in and reconnect it.');
        expect(html).not.toContain('Sign in with Tesla');
        expect(html).not.toContain('Reconnect Tesla');
    });
});
