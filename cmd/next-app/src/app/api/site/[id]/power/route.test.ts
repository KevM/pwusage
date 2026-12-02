import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { verifyAccessMock, refreshMock } = vi.hoisted(() => ({
    verifyAccessMock: vi.fn(),
    refreshMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verifyAccessMock }));
vi.mock('@/lib/today-refresh', () => ({ refreshLiveStatus: refreshMock }));

import { GET } from './route';

function callPower(siteId: string, query = '') {
    const suffix = query ? `?${query}` : '';
    return GET(new Request(`https://example.test/api/site/${siteId}/power${suffix}`), {
        params: Promise.resolve({ id: siteId }),
    });
}

describe('GET /api/site/[id]/power', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-24T12:00:00.000Z'));
        vi.resetAllMocks();
        verifyAccessMock.mockResolvedValue(true);
        refreshMock.mockResolvedValue({
            status: 'refreshed',
            liveStatus: {
                timestamp: new Date().toISOString(),
                percentage_charged: 73,
                solar_power: 1200,
                load_power: 900,
                battery_power: -500,
                grid_power: 200,
            },
        });
    });

    afterEach(() => vi.useRealTimers());

    it('forces a live reading by default and returns MobileLivePowerContract', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const response = await callPower('site-a');
        const body = await response.json();

        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
        expect(refreshMock).toHaveBeenCalledWith('site-a', { force: true, liveOnly: true });
        expect(body).toEqual({
            version: 1,
            siteID: 'site-a',
            stateOfCharge: 73,
            live: { solarPower: 1200, loadPower: 900, batteryPower: -500, gridPower: 200 },
            sources: {
                liveStatusAt: '2026-09-24T12:00:00.000Z',
                stateOfChargeAt: '2026-09-24T12:00:00.000Z',
            },
        });
        expect(info).toHaveBeenCalledWith(
            'request.completed',
            expect.objectContaining({ route: '/api/site/[id]/power', siteId: 'site-a', status: 200 }),
        );
        info.mockRestore();
    });

    it('uses the 60s cached mode when ?cached=1 is passed', async () => {
        const response = await callPower('site-a', 'cached=1');
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
        expect(refreshMock).toHaveBeenCalledWith('site-a', { cacheTtlMs: 60 * 1000, liveOnly: true });
    });

    it('ignores non-1 values of cached and forces live refresh', async () => {
        const response = await callPower('site-a', 'cached=0');
        expect(response.status).toBe(200);
        expect(refreshMock).toHaveBeenCalledWith('site-a', { force: true, liveOnly: true });
    });

    it('verifies siteId and site access before touching Tesla', async () => {
        expect((await callPower('')).status).toBe(400);
        expect(verifyAccessMock).not.toHaveBeenCalled();

        verifyAccessMock.mockResolvedValueOnce(false);
        const unauthorized = await callPower('site-a');
        expect(unauthorized.status).toBe(401);
        expect(unauthorized.headers.get('Cache-Control')).toBe('private, no-store');
        expect(refreshMock).not.toHaveBeenCalled();
    });

    it('nulls stateOfCharge when the live status timestamp is older than 2 hours', async () => {
        refreshMock.mockResolvedValue({
            status: 'cached',
            liveStatus: {
                timestamp: new Date(Date.now() - 3 * 3600_000).toISOString(),
                percentage_charged: 73,
                solar_power: 1200,
                load_power: 900,
                battery_power: -500,
                grid_power: 200,
            },
        });

        const response = await callPower('site-a', 'cached=1');
        const body = await response.json();
        expect(body.stateOfCharge).toBeNull();
        expect(body.sources.stateOfChargeAt).toBeNull();
    });

    it('returns 404 when the site does not exist', async () => {
        refreshMock.mockResolvedValue({ status: 'site-not-found' });
        const response = await callPower('site-a');
        expect(response.status).toBe(404);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    });

    it('returns 409 TESLA_CONNECTION_REQUIRED on connection-required or no-tokens', async () => {
        for (const status of ['connection-required', 'no-tokens'] as const) {
            refreshMock.mockResolvedValueOnce({ status });
            const response = await callPower('site-a');
            expect(response.status).toBe(409);
            expect(response.headers.get('Cache-Control')).toBe('private, no-store');
            expect(await response.json()).toEqual({
                error: 'Reconnect Tesla to update your data.',
                code: 'TESLA_CONNECTION_REQUIRED',
            });
        }
    });

    it('returns 503 without leaking Tesla errors when live readings are unavailable', async () => {
        refreshMock.mockResolvedValue({ status: 'error', errorMessage: 'private upstream detail' });
        const response = await callPower('site-a');
        expect(response.status).toBe(503);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
        expect(await response.json()).toEqual({ error: 'Live readings unavailable' });
    });

    it('maps thrown Tesla auth errors to 409 and unexpected errors to 500', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { TeslaAuthError } = await import('@/lib/tesla-client');

        refreshMock.mockRejectedValueOnce(new TeslaAuthError('Unauthorized', 401));
        const authRes = await callPower('site-a');
        expect(authRes.status).toBe(409);
        expect(await authRes.json()).toMatchObject({ code: 'TESLA_CONNECTION_REQUIRED' });

        refreshMock.mockRejectedValueOnce(new Error('unexpected boom'));
        const errRes = await callPower('site-a');
        expect(errRes.status).toBe(500);
        expect(errRes.headers.get('Cache-Control')).toBe('private, no-store');
        errSpy.mockRestore();
    });
});
