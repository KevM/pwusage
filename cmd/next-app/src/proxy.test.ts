import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    checkRefreshNeeded: vi.fn(),
}));

vi.mock('./lib/auth-jwt', () => ({
    checkRefreshNeeded: mocks.checkRefreshNeeded,
    COOKIE_MAX_AGE_SECONDS: 86400
}));

import { proxy } from './proxy';
import { NextRequest } from 'next/server';

afterEach(() => { vi.unstubAllEnvs(); });

describe('proxy middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('NODE_ENV', 'development');
    });

    it('leaves response untouched when no site_auth cookie is present', async () => {
        const req = new NextRequest('http://localhost/dashboard');
        const res = await proxy(req);

        expect(mocks.checkRefreshNeeded).not.toHaveBeenCalled();
        expect(res.cookies.get('site_auth')).toBeUndefined();
    });

    it('leaves response untouched when token does not need refresh', async () => {
        mocks.checkRefreshNeeded.mockResolvedValue(null);

        const req = new NextRequest('http://localhost/dashboard', {
            headers: { cookie: 'site_auth=current-valid-token' }
        });
        const res = await proxy(req);

        expect(mocks.checkRefreshNeeded).toHaveBeenCalledWith('current-valid-token');
        expect(res.cookies.get('site_auth')).toBeUndefined();
    });

    // When checkRefreshNeeded refuses a revoked session (token sv behind the
    // DB session_version), the proxy must not set a replacement cookie —
    // re-issuing would re-stamp the new sv and un-revoke the session.
    it('does not replace a cookie when refresh is refused for a revoked session', async () => {
        mocks.checkRefreshNeeded.mockResolvedValue(null);

        const req = new NextRequest('http://localhost/dashboard', {
            headers: { cookie: 'site_auth=revoked-session-token' }
        });
        const res = await proxy(req);

        expect(mocks.checkRefreshNeeded).toHaveBeenCalledWith('revoked-session-token');
        expect(res.cookies.get('site_auth')).toBeUndefined();
        expect(res.headers.get('set-cookie')).toBeNull();
    });

    it('refreshes site_auth cookie with httpOnly, sameSite=lax, maxAge, and secure in production', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        mocks.checkRefreshNeeded.mockResolvedValue('refreshed-token-xyz');

        const req = new NextRequest('http://localhost/dashboard', {
            headers: { cookie: 'site_auth=expiring-token' }
        });
        const res = await proxy(req);

        const setCookie = res.cookies.get('site_auth');
        expect(setCookie).toBeDefined();
        expect(setCookie?.value).toBe('refreshed-token-xyz');
        expect(setCookie?.httpOnly).toBe(true);
        expect(setCookie?.sameSite).toBe('lax');
        expect(setCookie?.maxAge).toBe(86400);
        expect(setCookie?.secure).toBe(true);
    });

    it('marks a refreshed cookie Secure for an HTTPS request outside production', async () => {
        mocks.checkRefreshNeeded.mockResolvedValue('refreshed-token-xyz');

        const req = new NextRequest('https://pwusage.test/dashboard', {
            headers: { cookie: 'site_auth=expiring-token' }
        });
        const res = await proxy(req);

        expect(res.cookies.get('site_auth')?.secure).toBe(true);
    });

    describe('iOS minimum-version gate', () => {
        it('returns 426 JSON with default storeUrl when an /api/* request is below MIN_IOS_APP_VERSION', async () => {
            vi.stubEnv('MIN_IOS_APP_VERSION', '1.2.0+5');
            vi.stubEnv('IOS_APP_STORE_URL', '');

            const req = new NextRequest('https://pwusage.test/api/sites', {
                headers: {
                    'x-pwusage-app-version': '1.2.0+4',
                    cookie: 'site_auth=expiring-token',
                },
            });
            const res = await proxy(req);

            expect(res.status).toBe(426);
            expect(res.headers.get('cache-control')).toBe('private, no-store');
            expect(mocks.checkRefreshNeeded).not.toHaveBeenCalled();
            await expect(res.json()).resolves.toEqual({
                error: 'Update PWUsage to continue.',
                code: 'APP_UPDATE_REQUIRED',
                minVersion: '1.2.0+5',
                storeUrl: 'https://testflight.apple.com',
            });
        });

        it('uses configured IOS_APP_STORE_URL in 426 responses', async () => {
            vi.stubEnv('MIN_IOS_APP_VERSION', '2.0.0');
            vi.stubEnv('IOS_APP_STORE_URL', 'https://apps.apple.com/app/id123456789');

            const req = new NextRequest('https://pwusage.test/api/site/site-1/live', {
                headers: { 'x-pwusage-app-version': '1.9.9+99' },
            });
            const res = await proxy(req);

            expect(res.status).toBe(426);
            await expect(res.json()).resolves.toEqual({
                error: 'Update PWUsage to continue.',
                code: 'APP_UPDATE_REQUIRED',
                minVersion: '2.0.0',
                storeUrl: 'https://apps.apple.com/app/id123456789',
            });
        });

        it('passes through when iOS version meets MIN_IOS_APP_VERSION', async () => {
            vi.stubEnv('MIN_IOS_APP_VERSION', '1.2.0+5');

            const req = new NextRequest('https://pwusage.test/api/sites', {
                headers: { 'x-pwusage-app-version': '1.2.0+5' },
            });
            const res = await proxy(req);

            expect(res.status).toBe(200);
        });

        it('passes through when X-PWUsage-App-Version header is missing', async () => {
            vi.stubEnv('MIN_IOS_APP_VERSION', '9.9.9');

            const req = new NextRequest('https://pwusage.test/api/sites');
            const res = await proxy(req);

            expect(res.status).toBe(200);
        });

        it('passes through when MIN_IOS_APP_VERSION is unset', async () => {
            vi.stubEnv('MIN_IOS_APP_VERSION', '');

            const req = new NextRequest('https://pwusage.test/api/sites', {
                headers: { 'x-pwusage-app-version': '0.1.0+1' },
            });
            const res = await proxy(req);

            expect(res.status).toBe(200);
        });

        it('does not gate non-API paths even when version header is below minimum', async () => {
            vi.stubEnv('MIN_IOS_APP_VERSION', '9.9.9');

            const req = new NextRequest('https://pwusage.test/dashboard', {
                headers: { 'x-pwusage-app-version': '0.1.0+1' },
            });
            const res = await proxy(req);

            expect(res.status).toBe(200);
        });
    });
});
