import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    return {
        verifySiteAccess: vi.fn(),
        findByUuidWithSite: vi.fn(),
        getSite: vi.fn(),
        repairConnection: vi.fn(),
        getSiteCurrencyCode: vi.fn(),
        getLatestEnergyData: vi.fn(),
        getCycleAggregates: vi.fn(),
        getRawEnergyData: vi.fn(),
        getUsageByTOU: vi.fn(),
        getTariffsForSite: vi.fn(),
        getSchedulesForSite: vi.fn(),
        after: vi.fn(),
        refreshLive: vi.fn(),
        refreshToday: vi.fn(),
        getSolarForecast: vi.fn(),
    };
});

vi.mock('next/server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('next/server')>();
    return {
        ...actual,
        after: mocks.after,
    };
});

vi.mock('@/lib/today-refresh', () => ({ refreshLiveStatus: mocks.refreshLive, refreshTodayData: mocks.refreshToday }));
vi.mock('@/lib/solar-forecast-service', () => ({ getSolarForecastForSite: mocks.getSolarForecast }));

vi.mock('@/lib/auth-checks', () => ({
    verifySiteAccess: mocks.verifySiteAccess
}));

vi.mock('@/lib/trmnl-installation-repo', () => ({
    TrmnlInstallationRepo: class {
        findByUuidWithSite = mocks.findByUuidWithSite;
        updateCarouselIndex = vi.fn();
    }
}));

vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSite = mocks.getSite;
        repairConnection = mocks.repairConnection;
        getSiteCurrencyCode = mocks.getSiteCurrencyCode;
    }
}));

vi.mock('@/lib/tariff-repo', () => ({
    TariffRepo: class {
        getTariffsForSite = mocks.getTariffsForSite;
        getSchedulesForSite = mocks.getSchedulesForSite;
    }
}));

vi.mock('@/lib/energy-repo', () => ({
    EnergyRepo: class {
        getLatestEnergyData = mocks.getLatestEnergyData;
        getCycleAggregates = mocks.getCycleAggregates;
        getRawEnergyData = mocks.getRawEnergyData;
        getUsageByTOU = mocks.getUsageByTOU;
        static buildTariffLookupMaps = () => ({ tariffMap: new Map(), scheduleMap: new Map() });
        static aggregateUsageByTOU = () => [];
    },
    sumTodayRows: () => ({ homeKwh: 0, gridNetKwh: 0, solarKwh: 0 })
}));

vi.mock('@/lib/db', () => ({
    pool: {
        query: vi.fn()
    }
}));

import { GET } from './route';

describe('/api/trmnl/markup', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({
            id: 'site-1',
            name: 'Oakridge',
            timezone: 'America/Chicago',
            tariffs: [],
            billing_start_day: 1
        });
        mocks.getLatestEnergyData.mockResolvedValue(null);
        mocks.getCycleAggregates.mockResolvedValue([]);
        mocks.getRawEnergyData.mockResolvedValue([]);
        mocks.getTariffsForSite.mockResolvedValue([]);
        mocks.getSchedulesForSite.mockResolvedValue([]);
        mocks.getSolarForecast.mockResolvedValue({ status: 'none' });
    });

    it.each(['old', 'missing', 'future'])('does not treat a recently cached %s source as fresh SOC', async kind => {
        const timestamp = kind === 'missing' ? undefined
            : new Date(Date.now() + (kind === 'old' ? -3600000 : 3600000)).toISOString();
        mocks.getSite.mockResolvedValue({
            id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [],
            last_live_refresh_at: Date.now(), live_status_cache: { percentage_charged: 87, timestamp },
        });
        const response = await GET(new Request('https://pwusage.test/api/trmnl/markup?site_id=site-1'));
        expect(response.status).toBe(200);
        expect(response.headers.get('X-SOC-Age-Minutes')).toMatch(/^stale:/);
    });

    it('returns DB markup on a cache miss without awaiting Tesla', async () => {
        mocks.getSite.mockResolvedValue({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r' });
        mocks.refreshLive.mockImplementation(() => new Promise(() => {}));
        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        expect(response.status).toBe(200);
        expect(mocks.refreshLive).not.toHaveBeenCalled();
        expect(mocks.after).toHaveBeenCalled();
    }, 1000);

    it('adds a ready-to-render document to site previews', async () => {
        mocks.getSite.mockResolvedValue({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r' });
        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        const body = await response.json();
        expect(body.document).toMatch(/^<!doctype html>/);
        expect(body.document).toContain(body.markup);
    });

    it.each(['site preview', 'device poll'])('draws the cached forecast through the evening on a %s', async (mode) => {
        const now = new Date('2026-12-02T18:00:00Z'); // Noon in Chicago.
        vi.useFakeTimers();
        vi.setSystemTime(now);
        try {
            const interval = (start: string, end: string, powerKw: number) => ({
                periodStart: Date.parse(start) / 1000,
                periodEnd: Date.parse(end) / 1000,
                powerKw,
            });
            mocks.getSolarForecast.mockResolvedValueOnce({
                status: 'ready',
                intervals: [
                    interval('2026-12-02T17:00:00Z', '2026-12-02T17:15:00Z', 4),
                    interval('2026-12-03T00:00:00Z', '2026-12-03T00:15:00Z', 2),
                    interval('2026-12-03T00:15:00Z', '2026-12-03T00:30:00Z', 0),
                    interval('2026-12-03T17:00:00Z', '2026-12-03T17:15:00Z', 40),
                ],
                attribution: { label: 'Forecast by Open-Meteo.', url: 'https://open-meteo.com/' },
            });

            let request = new Request('http://localhost/api/trmnl/markup?site_id=site-1');
            if (mode === 'device poll') {
                mocks.findByUuidWithSite.mockResolvedValueOnce({
                    installation: { uuid: 'device-uuid', access_token: 'device-token', json: null },
                    site: { id: 'site-1', timezone: 'America/Chicago', tariffs: [] },
                });
                request = new Request('http://localhost/api/trmnl/markup?uuid=device-uuid', {
                    headers: { Authorization: 'Bearer device-token' },
                });
            }
            const response = await GET(request);
            expect(response.status).toBe(200);
            expect(response.headers.get('X-Solar-Forecast')).toBe('ready');
            const body = await response.json();
            expect(mocks.getSolarForecast).toHaveBeenCalledWith(expect.objectContaining({ id: 'site-1' }), {
                now, allowBlockingRefresh: false, scheduleBackground: mocks.after,
            });
            expect(body.markup).toContain('data-series="solar-forecast"');
            expect(body.markup).toContain('>6pm</text>');
            expect(body.markup).toContain('>5</text>'); // Today's peak sets the scale, not tomorrow's.
            expect(body.markup).toContain('Forecast by Open-Meteo.');
            if (mode === 'site preview') expect(body.document).toContain(body.markup);
        } finally {
            vi.useRealTimers();
        }
    });

    it('skips the forecast lookup when the chart is disabled', async () => {
        const url = new URL('http://localhost/api/trmnl/markup?site_id=site-1');
        url.searchParams.set('component_config', JSON.stringify({ showEnergyChart: false }));
        const response = await GET(new Request(url));
        expect(response.status).toBe(200);
        expect(mocks.getSolarForecast).not.toHaveBeenCalled();
    });

    it('still returns the measured chart when the forecast lookup fails', async () => {
        mocks.getSolarForecast.mockRejectedValueOnce(new Error('Cache read failed'));
        mocks.getRawEnergyData.mockResolvedValueOnce([60, 55].map((minutesAgo) => ({
            timestamp: new Date(Date.now() - minutesAgo * 60_000),
            load_power: 100,
            solar_power: 100,
            battery_power: 0,
        })));
        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        expect(response.status).toBe(200);
        const { markup } = await response.json();
        expect(markup).toContain('>Solar</span>');
        expect(markup).not.toContain('data-series="solar-forecast"');
    });

    it.each(['uncertain', 'reconnect_required'])('renders stored data and a reconnect message for %s', async state => {
        mocks.getSite.mockResolvedValue({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r', tesla_refresh_state: state });
        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        const body = await response.json();
        expect(response.status).toBe(200);
        for (const markup of Object.values(body)) expect(markup).toContain('Reconnect Tesla to update your data.');
        expect(mocks.refreshLive).not.toHaveBeenCalled();
        expect(mocks.after).not.toHaveBeenCalled();
    });

    it('fails the connection over to a healthy member instead of rendering the reconnect state', async () => {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
        try {
            mocks.getSite
                .mockResolvedValueOnce({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r', tesla_refresh_state: 'reconnect_required' })
                .mockResolvedValue({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r2', tesla_refresh_state: 'ready' });
            mocks.repairConnection.mockResolvedValue('member-2');
            const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
            const body = await response.json();
            expect(mocks.repairConnection).toHaveBeenCalledWith('site-1');
            for (const markup of Object.values(body)) expect(markup).not.toContain('Reconnect Tesla to update your data.');
            expect(mocks.after).toHaveBeenCalled();
        } finally { vi.unstubAllEnvs(); }
    });

    it('renders live and chart sections while clearly withholding an incompletely priced bill',async()=>{
        const {IncompleteTariffAttributionError}=await import('@/lib/billing-availability');
        mocks.getCycleAggregates.mockRejectedValueOnce(new IncompleteTariffAttributionError());
        const response=await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1&component_config='+encodeURIComponent(JSON.stringify({showEstimatedBill:true,showEnergyChart:true}))));
        expect(response.status).toBe(200);
        const body=await response.json();
        expect(body.markup).toContain('Pricing unavailable');
        expect(body.markup).toContain('--');
        expect(response.headers.get('X-Billing-Status')).toBe('incomplete-attribution');
    });
    it('augments the site name with the generation timestamp in the site timezone', async () => {
        const mockTime = new Date('2026-05-20T12:30:00Z'); // 12:30 UTC -> 7:30 AM in America/Chicago
        vi.useFakeTimers();
        vi.setSystemTime(mockTime);

        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        const body = await response.json();

        expect(body.markup).toContain('Oakridge @ 7:30am');

        vi.useRealTimers();
    });

    // Session revocation (sign-out-everywhere) must not affect TRMNL device
    // polling: devices authenticate with installation bearer tokens, never
    // site_auth. This test forces the human authz check to fail and still
    // expects the device path to render.
    it('renders device (uuid) polls authenticated by installation bearer token without consulting session auth', async () => {
        mocks.verifySiteAccess.mockResolvedValue(false); // revoked human session
        mocks.findByUuidWithSite.mockResolvedValue({
            installation: {
                id: 'inst-1',
                uuid: 'device-uuid-1',
                access_token: 'device-token',
                json: null,
            },
            site: {
                id: 'site-1',
                name: 'Oakridge',
                timezone: 'America/Chicago',
                tariffs: [],
                billing_start_day: 1,
            },
        });

        const response = await GET(new Request('http://localhost/api/trmnl/markup?uuid=device-uuid-1', {
            headers: { Authorization: 'Bearer device-token' },
        }));

        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.markup).toContain('Oakridge');
        expect(body).not.toHaveProperty('document');
        // Human session authz must not be consulted on the device path.
        expect(mocks.verifySiteAccess).not.toHaveBeenCalled();
    });

    it('rejects a device poll whose bearer token does not match the installation', async () => {
        mocks.verifySiteAccess.mockResolvedValue(false);
        mocks.findByUuidWithSite.mockResolvedValue({
            installation: {
                id: 'inst-1',
                uuid: 'device-uuid-1',
                access_token: 'device-token',
                json: null,
            },
            site: {
                id: 'site-1',
                name: 'Oakridge',
                timezone: 'America/Chicago',
                tariffs: [],
                billing_start_day: 1,
            },
        });

        const response = await GET(new Request('http://localhost/api/trmnl/markup?uuid=device-uuid-1', {
            headers: { Authorization: 'Bearer wrong-token' },
        }));

        const body = await response.json();
        expect(body.markup).toContain('Plugin Auth Failed');
        expect(mocks.verifySiteAccess).not.toHaveBeenCalled();
    });

    // Preview mode is human auth: it must go through verifySiteAccess, which
    // now enforces active status and session_version.
    it('rejects preview (site_id) polls when the human session is revoked', async () => {
        mocks.verifySiteAccess.mockResolvedValue(false);

        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));

        expect(response.status).toBe(401);
        expect(mocks.verifySiteAccess).toHaveBeenCalledWith('site-1');
        expect(mocks.getSite).not.toHaveBeenCalled();
    });
});
