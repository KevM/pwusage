import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    cookies: vi.fn(),
    redirect: vi.fn((path: string) => { throw Object.assign(new Error('Redirect'), { digest: `NEXT_REDIRECT;replace;${path};307;` }); }),
    handleTeslaCallback: vi.fn(),
    signSiteToken: vi.fn(() => 'signed-site-token'),
    cookieDelete: vi.fn(),
    cookieSet: vi.fn(),
    getCookie: vi.fn(),
    getAuthState: vi.fn(async () => ({ isActive: true, sessionVersion: 0, roles: ['user'] })),
    getSitesForUser: vi.fn(async () => [{ id: 'site-1' }]),
    getCurrentSession: vi.fn(async () => null as { id: string; sessionVersion: number } | null),
    getConnectAccountSummary: vi.fn(),
    foldEmptyAccount: vi.fn(),
    claimTicket: vi.fn(),
    live: vi.fn(async () => true),
    createMobileLoginHandoff: vi.fn(async () => ({ code: 'opaque-handoff-code', attemptId: '9b47b05a-3f0b-498e-b604-9e43fa7df015' })),
}));

vi.mock('next/headers', () => ({
    cookies: mocks.cookies
}));

vi.mock('next/navigation', () => ({
    redirect: mocks.redirect
}));

vi.mock('@/lib/tesla-auth-service', () => ({
    TeslaAuthService: class {
        handleTeslaCallback = mocks.handleTeslaCallback;
    }
}));

vi.mock('@/lib/auth-jwt', () => ({
    signSiteToken: mocks.signSiteToken,
    COOKIE_MAX_AGE_SECONDS: 86400
}));
vi.mock('@/lib/mobile-login-handoff', () => ({
    createMobileLoginHandoff: mocks.createMobileLoginHandoff,
    isValidMobileLoginParameters: (challenge: string, state: string) => challenge.length === 43 && state.length >= 22,
}));

vi.mock('@/lib/user-repo', () => ({
    UserRepo: class {
        getAuthState = mocks.getAuthState;
    }
}));

vi.mock('@/lib/web-session', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/web-session')>();
    return { ...actual, issueWebSession: vi.fn(actual.issueWebSession) };
});

vi.mock('@/lib/auth-checks', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/auth-checks')>();
    return { ...actual, getCurrentSession: mocks.getCurrentSession };
});
vi.mock('@/lib/accounts/account-fold', () => ({
    getConnectAccountSummary: mocks.getConnectAccountSummary,
    foldEmptyAccount: mocks.foldEmptyAccount,
}));

vi.mock('@/lib/session-revocation-repo', () => ({ isSessionLive: mocks.live }));
vi.mock('@/lib/accounts/mobile-connect-ticket-repo', () => ({ claimMobileConnectTicket: mocks.claimTicket }));

vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSitesForUser = mocks.getSitesForUser;
    }
}));

import { issueWebSession } from '@/lib/web-session';
import { GET } from './route';

describe('GET /auth/tesla-callback', () => {
    const origEnv = process.env;

    beforeEach(() => {
        vi.clearAllMocks();
        process.env = {
            ...origEnv,
            DEV_TESLA_CLIENT_ID: 'client-123',
            DEV_TESLA_CLIENT_SECRET: 'secret-123'
        };

        mocks.cookies.mockResolvedValue({
            get: mocks.getCookie,
            set: mocks.cookieSet,
            delete: mocks.cookieDelete
        });
    });

    afterEach(() => {
        process.env = origEnv;
        // vi.clearAllMocks() clears calls but not implementations, and the mobile
        // tests below install a getCookie implementation. Reset it here so a test
        // that fails partway through cannot hand a mobile state cookie to the next
        // one - which would turn the web-path assertions into 307 redirects.
        mocks.getCookie.mockReset();
    });

    // The credential guard runs only for a callback that matches a login attempt.
    const withLegacyState = (extra: Record<string, string> = {}) => {
        const values: Record<string, string> = { auth_state: 'xyz', ...extra };
        mocks.getCookie.mockImplementation((name: string) => name in values ? { value: values[name] } : undefined);
    };

    it('returns 500 when environment variables are missing', async () => {
        delete process.env.DEV_TESLA_CLIENT_ID;
        withLegacyState();

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        const res = await GET(req);
        expect(res.status).toBe(500);
    });

    // handleTeslaCallback reads both via requireEnv and throws on a missing
    // one, so without this check a deploy missing DEV_TESLA_CLIENT_SECRET would
    // surface as an unhandled throw (raw 500 from Next) rather than this route's
    // own JSON. Asserted per-variable so adding a fourth cannot silently skip it.
    it.each([
        'DEV_TESLA_CLIENT_ID',
        'DEV_TESLA_CLIENT_SECRET',
    ])('returns 500 without reaching the auth service when %s is missing', async (variable) => {
        delete process.env[variable];
        withLegacyState();

        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        const res = await GET(req);

        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({ error: 'Server misconfigured' });
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
        expect(error.mock.calls.find(call => call[0] === 'tesla.sign-in.misconfigured')?.[1]).toMatchObject({
            reason: 'missing_credentials', teslaApp: 'tesla:pwusage',
            missing: variable === 'DEV_TESLA_CLIENT_ID' ? 'client_id' : 'client_secret',
        });
        error.mockRestore();
    });

    // A whitespace-only value is not a value: requireEnv trims and then rejects it,
    // so the guard above has to agree. Truthiness alone would pass it, and the
    // request would then die downstream as `invalid-id-token` (or a raw throw) -
    // the exact misleading outcome this guard exists to prevent. Same two
    // variables as the missing-var case above, so a third cannot skip this.
    it.each([
        'DEV_TESLA_CLIENT_ID',
        'DEV_TESLA_CLIENT_SECRET',
    ])('treats a whitespace-only %s as missing', async (variable) => {
        process.env[variable] = '   ';
        withLegacyState();

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        const res = await GET(req);

        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({ error: 'Server misconfigured' });
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
    });

    it('does not require the retired audience environment variable', async () => {
        delete process.env.PUBLIC_TESLA_OAUTH_AUDIENCE;
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'state-mismatch' });

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        const res = await GET(req);

        expect(mocks.handleTeslaCallback).toHaveBeenCalled();
        expect(res.status).toBe(401);
    });

    it('returns mobile login to the app when the client id is whitespace-only', async () => {
        process.env.DEV_TESLA_CLIENT_ID = '   ';
        withLegacyState({ auth_mobile_state: 'B'.repeat(32) });

        const response = await GET(new NextRequest('https://pwusage.test/auth/tesla-callback?code=tesla-code&state=xyz'));
        const location = response.headers.get('location') || '';

        expect(location).toMatch(/^pwusage:\/\/auth\/callback\?/);
        expect(location).toContain('error=login_unavailable');
        expect(location).toContain('state=' + 'B'.repeat(32));
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_mobile_state');
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
    });

    it.each([
        [{ status: 'fleet-api-failed', reason: 'sites' }, { outcome: 'fleet-api-failed', reason: 'sites' }],
        [{ status: 'token-exchange-failed', statusCode: 502 }, { outcome: 'token-exchange-failed', statusCode: 502 }],
    ])('logs the failure details with the sign-in result: %j', async (failure, expected) => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        mocks.handleTeslaCallback.mockResolvedValue(failure);
        mocks.getCookie.mockReturnValue(undefined);

        await GET(new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz'));

        const entry = warn.mock.calls.find(call => call[0] === 'tesla.sign-in.result')?.[1];
        expect(entry).toMatchObject(expected);
        warn.mockRestore();
    });

    it('names the attempt\'s Tesla app on the callback and result events', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'token-exchange-failed', statusCode: 502 });
        mocks.getCookie.mockReturnValue(undefined);

        await GET(new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz'));

        // No attempt cookie: the legacy app.
        expect(info.mock.calls.find(call => call[0] === 'tesla.sign-in.callback')?.[1]).toMatchObject({ teslaApp: 'tesla:pwusage' });
        expect(warn.mock.calls.find(call => call[0] === 'tesla.sign-in.result')?.[1]).toMatchObject({ teslaApp: 'tesla:pwusage' });
        info.mockRestore();
        warn.mockRestore();
    });

    // Once the legacy app's credentials are retired, cookieless probes must not page the
    // misconfiguration monitor: they fail on their own parameters or continuity first.
    it.each([
        ['no parameters', '', 400],
        ['code only', '?code=abc', 400],
        ['an unmatched code and state', '?code=abc&state=xyz', 401],
    ])('rejects a cookieless probe with %s without a misconfigured event', async (_label, query, status) => {
        delete process.env.DEV_TESLA_CLIENT_ID;
        delete process.env.DEV_TESLA_CLIENT_SECRET;
        // The real service rejects an unmatched state before reading any credential.
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'state-mismatch' });
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const res = await GET(new NextRequest(`http://localhost:5173/auth/tesla-callback${query}`));

        expect(res.status).toBe(status);
        expect(error.mock.calls.find(call => call[0] === 'tesla.sign-in.misconfigured')).toBeUndefined();
        error.mockRestore();
        warn.mockRestore();
    });

    it('returns 400 when code or state parameters are missing', async () => {
        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc');
        const res = await GET(req);
        expect(res.status).toBe(400);
    });

    it('maps auth service failure statuses to expected HTTP responses', async () => {
        const failureCases = [
            { status: 'state-mismatch', expectedHttp: 401 },
            { status: 'token-exchange-failed', statusCode: 502, expectedHttp: 502 },
            { status: 'invalid-id-token', expectedHttp: 401 },
            { status: 'nonce-mismatch', expectedHttp: 401 },
            { status: 'db-error', expectedHttp: 500 },
            { status: 'fleet-api-failed', reason: 'region', expectedHttp: 502 }
        ];

        for (const failure of failureCases) {
            vi.clearAllMocks();
            mocks.handleTeslaCallback.mockResolvedValue(failure);

            const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
            const res = await GET(req);
            expect(res.status).toBe(failure.expectedHttp);
        }
    });

    it.each([
        ['registration-paused', { status: 'registration-paused' }, 503, 'New accounts are temporarily paused.'],
        ['db-error', { status: 'db-error' }, 500, 'Could not finish Tesla sign-in'],
        ['fleet-api-failed', { status: 'fleet-api-failed', reason: 'region' }, 502, 'Failed to load Tesla products'],
        ['identity-conflict', { status: 'identity-conflict' }, 409, 'This Tesla account cannot sign in to the existing Grid Squirrel account for its email'],
    ])('returns %s as an explicit error instead of a success redirect', async (_label, result, expectedHttp, expectedError) => {
        mocks.handleTeslaCallback.mockResolvedValue(result);
        mocks.getCookie.mockReturnValue(undefined);

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        const res = await GET(req);

        expect(res.status).toBe(expectedHttp);
        expect(await res.json()).toEqual({ error: expectedError });
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_state');
        expect(mocks.cookieSet).not.toHaveBeenCalledWith('site_auth', expect.any(String), expect.any(Object));
        expect(mocks.redirect).not.toHaveBeenCalled();
    });

    it('deletes auth cookies and sets site_auth on success with sites/roles', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success',
            siteIds: ['site-1'],
            roles: ['user'],
            userId: 'user-123'
        });
        mocks.getCookie.mockReturnValue(undefined);

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        await expect(GET(req)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });

        expect(mocks.cookieSet).toHaveBeenCalledWith('site_auth', 'signed-site-token', expect.any(Object));
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_state');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_nonce');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_callback');
        expect(mocks.redirect).toHaveBeenCalledWith('/');
        // Fresh logins stamp the DB session_version so a re-login after
        // sign-out-everywhere is not immediately treated as a revoked session.
        expect(mocks.getAuthState).toHaveBeenCalledWith('user-123');
        expect(mocks.signSiteToken).toHaveBeenCalledWith(['site-1'], ['user'], 'user-123', undefined, 0, undefined);
    });

    it('issues the Tesla session from this login\'s resolved sites and roles, not the DB', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success',
            siteIds: ['site-9'],
            roles: ['admin'],
            userId: 'user-123'
        });
        mocks.getCookie.mockReturnValue(undefined);

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        await expect(GET(req)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });

        expect(issueWebSession).toHaveBeenCalledWith('user-123', req, 'tesla', { siteIds: ['site-9'], roles: ['admin'] });
        expect(mocks.signSiteToken).toHaveBeenCalledWith(['site-9'], ['admin'], 'user-123', undefined, 0, undefined);
    });

    it('stamps the current DB session_version into a fresh-login token after a bump', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success',
            siteIds: ['site-1'],
            roles: ['user'],
            userId: 'user-123'
        });
        mocks.getCookie.mockReturnValue(undefined);
        mocks.getAuthState.mockResolvedValueOnce({ isActive: true, sessionVersion: 4, roles: ['user'] });

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        await expect(GET(req)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });

        expect(mocks.signSiteToken).toHaveBeenCalledWith(['site-1'], ['user'], 'user-123', undefined, 4, undefined);
    });

    it('does not set site_auth when success result has no sites and no admin role', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success',
            siteIds: [],
            roles: [],
            userId: 'user-123'
        });

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        await expect(GET(req)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });

        expect(mocks.cookieSet).not.toHaveBeenCalledWith('site_auth', expect.any(String), expect.any(Object));
        expect(mocks.cookieDelete).toHaveBeenCalledWith('site_auth');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_state');
        expect(mocks.redirect).toHaveBeenCalledWith('/no-sites');
    });

    it('sets site_auth and redirects to /account-delete when a zero-site user signs in to delete their account', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success',
            siteIds: [],
            roles: [],
            userId: 'user-123',
        });
        mocks.getCookie.mockImplementation((name: string) => name === 'auth_callback' ? { value: '/account-delete' } : undefined);

        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        await expect(GET(req)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });

        expect(mocks.cookieSet).toHaveBeenCalledWith('site_auth', 'signed-site-token', expect.any(Object));
        expect(mocks.redirect).toHaveBeenCalledWith('/account-delete');
    });

    it('redirects a product-less new account to the no-products page without a session', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'no-energy-products' });
        const req = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        await expect(GET(req)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.cookieSet).not.toHaveBeenCalledWith('site_auth', expect.any(String), expect.any(Object));
        expect(mocks.cookieDelete).toHaveBeenCalledWith('site_auth');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_state');
        expect(mocks.redirect).toHaveBeenCalledWith('/no-sites?reason=no-products');
    });

    it('ends a native sign-in of a product-less new account with the no_sites error', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'no-energy-products' });
        const mobileCookies: Record<string, string> = {
            auth_mobile_attempt: '9b47b05a-3f0b-498e-b604-9e43fa7df015',
            auth_mobile_challenge: 'A'.repeat(43),
            auth_mobile_state: 'B'.repeat(32),
        };
        mocks.getCookie.mockImplementation((name: string) => mobileCookies[name]
            ? { value: mobileCookies[name] }
            : undefined);
        const response = await GET(new NextRequest('https://pwusage.test/auth/tesla-callback?code=tesla-code&state=xyz'));
        expect(response.headers.get('location')).toContain('error=no_sites');
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_mobile_attempt');
    });

    it('redirects to saved callback only when it is safe relative path', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success',
            siteIds: ['site-1'],
            roles: [],
            userId: 'user-123'
        });

        // Test safe path
        mocks.getCookie.mockImplementation((name: string) => name === 'auth_callback' ? { value: '/dashboard' } : undefined);
        const req1 = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        await expect(GET(req1)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.redirect).toHaveBeenCalledWith('/dashboard');

        // Test unsafe path falls back to '/'
        vi.clearAllMocks();
        mocks.getCookie.mockImplementation((name: string) => name === 'auth_callback' ? { value: '//evil.com' } : undefined);
        const req2 = new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz');
        await expect(GET(req2)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.redirect).toHaveBeenCalledWith('/');
    });

    it('redirects native login to the fixed callback using only an opaque code and state', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success', siteIds: ['site-1'], roles: ['user'], userId: 'user-123',
        });
        const mobileCookies: Record<string, string> = {
            auth_mobile_attempt: '9b47b05a-3f0b-498e-b604-9e43fa7df015',
            auth_mobile_challenge: 'A'.repeat(43),
            auth_mobile_state: 'B'.repeat(32),
        };
        mocks.getCookie.mockImplementation((name: string) => mobileCookies[name]
            ? { value: mobileCookies[name] }
            : undefined);

        const response = await GET(new NextRequest('https://pwusage.test/auth/tesla-callback?code=tesla-code&state=xyz'));
        const location = response.headers.get('location') || '';
        expect(location).toMatch(/^pwusage:\/\/auth\/callback\?/);
        expect(location).toContain('code=opaque-handoff-code');
        expect(location).toContain('attempt=9b47b05a-3f0b-498e-b604-9e43fa7df015');
        expect(location).toContain('state=' + 'B'.repeat(32));
        expect(location).not.toContain('site_auth');
        expect(location).not.toContain('tesla-code');
        expect(mocks.cookieSet).not.toHaveBeenCalledWith('site_auth', expect.any(String), expect.any(Object));
        expect(mocks.createMobileLoginHandoff).toHaveBeenCalledWith(expect.objectContaining({
            userId: 'user-123', siteIds: ['site-1'], codeChallenge: 'A'.repeat(43),
        }));
        expect(response.headers.get('cache-control')).toContain('no-store');
    });

    it('clears transient login cookies on native no-site outcomes', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success', siteIds: [], roles: [], userId: 'user-123',
        });
        const mobileCookies: Record<string, string> = {
            auth_mobile_attempt: '9b47b05a-3f0b-498e-b604-9e43fa7df015',
            auth_mobile_challenge: 'A'.repeat(43),
            auth_mobile_state: 'B'.repeat(32),
        };
        mocks.getCookie.mockImplementation((name: string) => mobileCookies[name]
            ? { value: mobileCookies[name] }
            : undefined);

        const response = await GET(new NextRequest('https://pwusage.test/auth/tesla-callback?code=tesla-code&state=xyz'));
        expect(response.headers.get('location')).toContain('error=no_sites');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_mobile_attempt');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_state');
        expect(mocks.cookieSet).not.toHaveBeenCalledWith('site_auth', expect.any(String), expect.any(Object));
    });

    it('clears transient login cookies when OAuth state validation fails', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'state-mismatch' });
        const mobileCookies: Record<string, string> = {
            auth_mobile_attempt: '9b47b05a-3f0b-498e-b604-9e43fa7df015',
            auth_mobile_challenge: 'A'.repeat(43),
            auth_mobile_state: 'B'.repeat(32),
        };
        mocks.getCookie.mockImplementation((name: string) => mobileCookies[name]
            ? { value: mobileCookies[name] }
            : undefined);

        const response = await GET(new NextRequest('https://pwusage.test/auth/tesla-callback?code=tesla-code&state=wrong'));
        expect(response.headers.get('location')).toContain('error=state_mismatch');
        expect(response.headers.get('location')).toContain('state=' + 'B'.repeat(32));
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_mobile_attempt');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_state');
    });

    it.each([
        ['Tesla denial', '?error=access_denied&state=xyz', 'access_denied'],
        ['missing code', '?state=xyz', 'missing_code_or_state'],
    ])('returns mobile login to the app after %s', async (_case, query, expectedError) => {
        mocks.getCookie.mockImplementation((name: string) => name === 'auth_mobile_state'
            ? { value: 'B'.repeat(32) }
            : undefined);

        const response = await GET(new NextRequest(`https://pwusage.test/auth/tesla-callback${query}`));
        const location = response.headers.get('location') || '';
        expect(location).toMatch(/^pwusage:\/\/auth\/callback\?/);
        expect(location).toContain(`error=${expectedError}`);
        expect(location).toContain('state=' + 'B'.repeat(32));
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_mobile_state');
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
    });

    it.each([
        ['token-exchange-failed', 'token_exchange_failed'],
        ['invalid-id-token', 'invalid_id_token'],
        ['nonce-mismatch', 'nonce_mismatch'],
        ['registration-paused', 'login_unavailable'],
        ['db-error', 'login_unavailable'],
        ['fleet-api-failed', 'product_import_failed'],
        ['identity-conflict', 'account_conflict'],
    ])('returns mobile login to the app after %s', async (status, expectedError) => {
        mocks.handleTeslaCallback.mockResolvedValue({ status, statusCode: 502 });
        const mobileCookies: Record<string, string> = {
            auth_mobile_attempt: '9b47b05a-3f0b-498e-b604-9e43fa7df015',
            auth_mobile_challenge: 'A'.repeat(43),
            auth_mobile_state: 'B'.repeat(32),
        };
        mocks.getCookie.mockImplementation((name: string) => mobileCookies[name]
            ? { value: mobileCookies[name] }
            : undefined);

        const response = await GET(new NextRequest('https://pwusage.test/auth/tesla-callback?code=tesla-code&state=xyz'));
        expect(response.headers.get('location')).toContain(`error=${expectedError}`);
        expect(response.headers.get('location')).toContain('state=' + 'B'.repeat(32));
    });

    it('returns to the fixed app callback without a code if handoff persistence fails', async () => {
        mocks.handleTeslaCallback.mockResolvedValue({
            status: 'success', siteIds: ['site-1'], roles: ['user'], userId: 'user-123',
        });
        mocks.createMobileLoginHandoff.mockRejectedValueOnce(new Error('database unavailable'));
        const mobileCookies: Record<string, string> = {
            auth_mobile_attempt: '9b47b05a-3f0b-498e-b604-9e43fa7df015',
            auth_mobile_challenge: 'A'.repeat(43),
            auth_mobile_state: 'B'.repeat(32),
        };
        mocks.getCookie.mockImplementation((name: string) => mobileCookies[name]
            ? { value: mobileCookies[name] }
            : undefined);

        const response = await GET(new NextRequest('https://pwusage.test/auth/tesla-callback?code=tesla-code&state=xyz'));
        const location = response.headers.get('location') || '';
        expect(location).toContain('error=login_unavailable');
        expect(location).not.toContain('code=');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('auth_mobile_attempt');
    });
});

// Exercise both real route handlers against one browser cookie jar. The auth-service
// stub checks continuity, leaving Tesla HTTP calls and DB provisioning out of this test.
import { GET as loginGET } from '@/app/login/route';
import { loginAttemptCookieName } from '@/lib/tesla-login-attempt';

describe('GET /auth/tesla-callback connecting to a signed-in account', () => {
    const summary = (id: string, over: Record<string, unknown> = {}) => ({ id, isActive: true, confirmedEmail: null, isEmpty: true, ...over });
    // A v2 web attempt; `connectUserId` is the account that started it from /login.
    const STATE = `v2.${'a'.repeat(32)}`;
    const request = () => new NextRequest(`http://localhost:5173/auth/tesla-callback?code=abc&state=${STATE}`);
    const withAttempt = (fields: { connectUserId?: string; callback?: string } = {}) => {
        const value = JSON.stringify({ nonce: 'b'.repeat(32), loginId: '00000000-0000-4000-8000-000000000000',
            expiresAt: Date.now() + 60_000, ...fields });
        mocks.getCookie.mockImplementation((name: string) => name === loginAttemptCookieName(STATE) ? { value } : undefined);
    };
    const success = (userId: string, siteIds: string[] = ['site-1']) => ({ status: 'success', siteIds, roles: ['user'], userId });
    const noticeCookie = () => {
        const call = mocks.cookieSet.mock.calls.find(([name]) => name === 'connect_notice');
        return call ? { value: JSON.parse(call[1] as string) as unknown, options: call[2] as Record<string, unknown> } : undefined;
    };
    const signedInAs = (id: string, over: Record<string, unknown> = {}) => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        withAttempt({ connectUserId: id });
        mocks.getCurrentSession.mockResolvedValue({ id, sessionVersion: 4 });
        // The account's stored version matches the signed-in session's until a test revokes it.
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.getConnectAccountSummary.mockImplementation(async (userId: string) => userId === id ? summary(id, over) : null);
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('DEV_TESLA_CLIENT_ID', 'client-123');
        vi.stubEnv('DEV_TESLA_CLIENT_SECRET', 'secret-123');
        mocks.cookies.mockResolvedValue({ get: mocks.getCookie, set: mocks.cookieSet, delete: mocks.cookieDelete });
        mocks.getCookie.mockReturnValue(undefined);
        mocks.getCurrentSession.mockResolvedValue(null);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        mocks.getCookie.mockReset();
    });

    it('switch on, signed in empty, new Tesla login: folds into the new account and issues a session for it', async () => {
        signedInAs('empty-h');
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.foldEmptyAccount.mockResolvedValue({ ok: true, targetSessionVersion: 9 });
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.handleTeslaCallback).toHaveBeenCalledWith(expect.objectContaining({ createAccount: true }));
        // The signed-in account's session version is rechecked under the fold's row lock.
        expect(mocks.foldEmptyAccount).toHaveBeenCalledWith({ from: 'empty-h', into: 'tesla-l', expectedFromSessionVersion: 4 });
        expect(issueWebSession).toHaveBeenCalledWith('tesla-l', expect.anything(), 'tesla', { siteIds: ['site-1'], roles: ['user'] });
        expect(mocks.redirect).toHaveBeenCalledWith('/');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('connect_notice');
    });

    it('switch on, L = H: a successful connect clears an earlier notice', async () => {
        signedInAs('user-123');
        mocks.handleTeslaCallback.mockResolvedValue(success('user-123'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.cookieDelete).toHaveBeenCalledWith('connect_notice');
    });

    it('a refusal keeps its own notice (does not clear it)', async () => {
        signedInAs('user-123', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'no-account' });
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.cookieDelete).not.toHaveBeenCalledWith('connect_notice');
    });

    it('switch on, signed in empty, Tesla login owned by a confirmed account: keeps the signed-in cookie, sets the notice with the masked email, redirects to /account', async () => {
        signedInAs('empty-h');
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) =>
            id === 'empty-h' ? summary(id) : summary(id, { confirmedEmail: 'jane@example.com', isEmpty: false }));
        mocks.handleTeslaCallback.mockResolvedValue(success('owner-l'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(noticeCookie()?.value).toEqual({ reason: 'owned_by_confirmed_account', maskedEmail: 'j•••@example.com' });
        expect(noticeCookie()?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', maxAge: 120 });
        expect(mocks.foldEmptyAccount).not.toHaveBeenCalled();
        expect(issueWebSession).not.toHaveBeenCalled();
        expect(mocks.cookieDelete).not.toHaveBeenCalledWith('site_auth');
        expect(mocks.redirect).toHaveBeenCalledWith('/account');
    });

    it('marks the notice cookie secure from the request (https behind a proxy), not from NODE_ENV', async () => {
        signedInAs('full-h', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'no-account' });
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(noticeCookie()?.options).toMatchObject({ secure: false });

        mocks.cookieSet.mockClear();
        const proxied = new NextRequest(request().url, { headers: { 'x-forwarded-proto': 'https' } });
        await expect(GET(proxied)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(noticeCookie()?.options).toMatchObject({ secure: true });
    });

    it('switch on, signed in not empty: passes createAccount false; no-account sets the notice and keeps the cookie', async () => {
        signedInAs('full-h', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'no-account' });
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.handleTeslaCallback).toHaveBeenCalledWith(expect.objectContaining({ createAccount: false }));
        expect(noticeCookie()?.value).toEqual({ reason: 'signed_in_account_not_empty' });
        expect(mocks.cookieDelete).not.toHaveBeenCalledWith('site_auth');
        expect(mocks.redirect).toHaveBeenCalledWith('/account');
    });

    it('switch on, signed in empty, zero sites (no-energy-products): keeps the cookie, notice no_energy_products', async () => {
        signedInAs('empty-h');
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'no-energy-products' });
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(noticeCookie()?.value).toEqual({ reason: 'no_energy_products' });
        expect(mocks.cookieDelete).not.toHaveBeenCalledWith('site_auth');
        expect(mocks.redirect).toHaveBeenCalledWith('/account');
    });

    it('switch on, L = H with zero sites: issues the session (no site_auth delete) and redirects to the callback', async () => {
        signedInAs('user-123');
        mocks.handleTeslaCallback.mockResolvedValue(success('user-123', []));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(issueWebSession).toHaveBeenCalledWith('user-123', expect.anything(), 'tesla', { siteIds: [], roles: ['user'] },
            { continuingSessionVersion: 4 });
        expect(mocks.cookieDelete).not.toHaveBeenCalledWith('site_auth');
        expect(mocks.redirect).toHaveBeenCalledWith('/');
    });

    it('switch on, signed in, identity-conflict: keeps the cookie, sets the notice, redirects to /account', async () => {
        signedInAs('empty-h');
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'identity-conflict' });
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(noticeCookie()?.value).toEqual({ reason: 'identity_conflict' });
        expect(mocks.cookieDelete).not.toHaveBeenCalledWith('site_auth');
        expect(mocks.redirect).toHaveBeenCalledWith('/account');
    });

    it('switch on, a fold refused as inactive reports the closed account', async () => {
        signedInAs('empty-h');
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.foldEmptyAccount.mockResolvedValue({ ok: false, reason: 'inactive' });
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(noticeCookie()?.value).toEqual({ reason: 'resolved_account_inactive' });
    });

    it('switch on, L = H: the reconnect continues the signed-in session at its own version', async () => {
        signedInAs('user-123');
        mocks.handleTeslaCallback.mockResolvedValue(success('user-123'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(issueWebSession).toHaveBeenCalledWith('user-123', expect.anything(), 'tesla',
            { siteIds: ['site-1'], roles: ['user'] }, { continuingSessionVersion: 4 });
    });

    it('switch on, L = H and a sign out everywhere during the Tesla exchange: no replacement session, back to /account', async () => {
        signedInAs('user-123');
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 5, roles: ['user'] });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-123'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.cookieSet).not.toHaveBeenCalledWith('site_auth', expect.any(String), expect.any(Object));
        expect(mocks.redirect).toHaveBeenCalledWith('/account');
        expect(mocks.redirect).not.toHaveBeenCalledWith('/');
    });

    it('switch on, a sign out everywhere during the Tesla exchange stops the fold: no session, back to /account', async () => {
        signedInAs('empty-h');
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.foldEmptyAccount.mockResolvedValue({ ok: false, reason: 'stale_session' });
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(issueWebSession).not.toHaveBeenCalled();
        expect(noticeCookie()).toBeUndefined();
        expect(mocks.redirect).toHaveBeenCalledWith('/account');
    });

    it('switch on, a lost fold race refuses without an address', async () => {
        signedInAs('empty-h');
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.foldEmptyAccount.mockResolvedValue({ ok: false, reason: 'claimed' });
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(noticeCookie()?.value).toEqual({ reason: 'owned_by_confirmed_account' });
        expect(issueWebSession).not.toHaveBeenCalled();
    });

    it('switch on, a plain web attempt (no bound account) never signs in: no code exchange, off to /sign-in', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        withAttempt({ callback: '/site/abc' });
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
        expect(issueWebSession).not.toHaveBeenCalled();
        expect(mocks.redirect).toHaveBeenCalledWith('/sign-in?callback=%2Fsite%2Fabc');
    });

    it('switch on, a native callback whose attempt cookie expired still closes the app sheet with state_mismatch', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'state-mismatch' });
        const response = await GET(new NextRequest(`http://localhost:5173/auth/tesla-callback?code=abc&state=v2.m.${'c'.repeat(32)}`));
        expect(response.headers.get('location')).toBe('pwusage://auth/callback?error=state_mismatch');
        expect(mocks.redirect).not.toHaveBeenCalled();
    });

    it('switch on, a web callback with no matching attempt still answers 401 state mismatch', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'state-mismatch' });
        const response = await GET(request());
        expect(response.status).toBe(401);
        expect(mocks.redirect).not.toHaveBeenCalled();
    });

    it('switch on, a legacy attempt (no v2 state) never signs in either', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mocks.getCookie.mockImplementation((name: string) => name === 'auth_state' ? { value: 'xyz' } : undefined);
        await expect(GET(new NextRequest('http://localhost:5173/auth/tesla-callback?code=abc&state=xyz')))
            .rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
        expect(issueWebSession).not.toHaveBeenCalled();
    });

    it.each([
        ['signed out (cookie cleared mid-flow)', null],
        ['another account signed in (session swapped)', { id: 'other-h', sessionVersion: 0 }],
    ])('switch on, a connect attempt with %s: no code exchange, no fold, no session', async (_label, session) => {
        signedInAs('empty-h');
        mocks.getCurrentSession.mockResolvedValue(session);
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
        expect(mocks.foldEmptyAccount).not.toHaveBeenCalled();
        expect(issueWebSession).not.toHaveBeenCalled();
        expect(mocks.redirect).toHaveBeenCalledWith('/account');
    });

    it('switch on, signed-out account deletion signs in an unclaimed Tesla account (even with zero sites)', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        withAttempt({ callback: '/account-delete' });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id, { isEmpty: false }));
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l', []));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        // Deleting never creates an account for a Tesla login that has none.
        expect(mocks.handleTeslaCallback).toHaveBeenCalledWith(expect.objectContaining({ createAccount: false }));
        expect(issueWebSession).toHaveBeenCalledWith('tesla-l', expect.anything(), 'tesla', { siteIds: [], roles: ['user'] });
        expect(mocks.redirect).toHaveBeenCalledWith('/account-delete');
    });

    it('switch on, signed-out account deletion for a Tesla login with no account: nothing to delete, no session', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        withAttempt({ callback: '/account-delete' });
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'no-account' });
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(issueWebSession).not.toHaveBeenCalled();
        expect(mocks.redirect).toHaveBeenCalledWith('/account-delete/done?reason=no-account');
    });

    it('switch on, signed-out account deletion for an inactive account issues nothing', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        withAttempt({ callback: '/account-delete' });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id, { isActive: false, isEmpty: false }));
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(issueWebSession).not.toHaveBeenCalled();
        expect(mocks.redirect).toHaveBeenCalledWith('/sign-in?callback=%2Faccount-delete');
    });

    it('switch on, signed-out account deletion for a confirmed account issues nothing: sign in with email instead', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        withAttempt({ callback: '/account-delete' });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) =>
            summary(id, { confirmedEmail: 'jane@example.com', isEmpty: false }));
        mocks.handleTeslaCallback.mockResolvedValue(success('owner-l'));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(issueWebSession).not.toHaveBeenCalled();
        expect(mocks.redirect).toHaveBeenCalledWith('/sign-in?callback=%2Faccount-delete');
    });

    it('switch off: no createAccount, no session read, and zero sites still deletes the cookie', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        mocks.getCurrentSession.mockResolvedValue({ id: 'user-123', sessionVersion: 0 });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-123', []));
        await expect(GET(request())).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.getCurrentSession).not.toHaveBeenCalled();
        expect(mocks.handleTeslaCallback.mock.calls[0][0]).not.toHaveProperty('createAccount');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('site_auth');
        expect(mocks.redirect).toHaveBeenCalledWith('/no-sites');
    });
});

describe('overlapping login attempts', () => {
    const jar = new Map<string, string>();
    beforeEach(() => {
        vi.clearAllMocks();
        jar.clear();
        vi.stubEnv('VERCEL_ENV', 'preview');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://pwusage.test');
        vi.stubEnv('DEV_TESLA_CLIENT_ID', 'client');
        vi.stubEnv('DEV_TESLA_CLIENT_SECRET', 'secret');
        mocks.cookieDelete.mockImplementation((name: string) => { jar.delete(name); });
        mocks.cookieSet.mockImplementation((name: string, value: string) => { jar.set(name, value); });
        mocks.getCookie.mockImplementation((name: string) => jar.has(name) ? { value: jar.get(name) } : undefined);
        mocks.cookies.mockResolvedValue({
            get: mocks.getCookie, set: mocks.cookieSet, delete: mocks.cookieDelete,
            getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        });
        mocks.handleTeslaCallback.mockImplementation(async (params: {
            state: string; savedState: string; savedNonce: string; code: string;
        }) => {
            if (params.state !== params.savedState) return { status: 'state-mismatch' };
            // The fixture code stands for an ID token carrying the attempt's nonce.
            if (params.code !== params.savedNonce) return { status: 'nonce-mismatch' };
            return { status: 'success', siteIds: ['site-1'], roles: ['user'], userId: 'user-123' };
        });
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        mocks.cookieDelete.mockReset();
        mocks.cookieSet.mockReset();
        mocks.getCookie.mockReset();
        mocks.handleTeslaCallback.mockReset();
    });

    async function start(query: string) {
        await expect(loginGET(new NextRequest(`https://pwusage.test/login${query}`))).rejects.toMatchObject({
            digest: expect.stringContaining('NEXT_REDIRECT;'),
        });
        const authorize = new URL(mocks.redirect.mock.calls.at(-1)?.[0] as string);
        return { state: authorize.searchParams.get('state') ?? '', code: authorize.searchParams.get('nonce') ?? '' };
    }
    const callback = (attempt: { state: string; code: string }) => GET(new NextRequest(
        `https://pwusage.test/auth/tesla-callback?${new URLSearchParams(attempt)}`,
    ));

    it.each([[0, 1], [1, 0]])('completes web attempts in order %s then %s with their own return destinations', async (first, second) => {
        const attempts = [await start('?callback=/one'), await start('?callback=/two')];
        for (const index of [first, second]) {
            await expect(callback(attempts[index])).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
            expect(mocks.redirect).toHaveBeenLastCalledWith(index === 0 ? '/one' : '/two');
        }
        expect(jar.has('site_auth')).toBe(true);
        expect([...jar.keys()].filter(name => name.startsWith('auth_attempt_'))).toEqual([]);
    });

    it("hands the attempt's Tesla app to the auth service and guards its credentials", async () => {
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_CLIENT_ID', 'new-id');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_SECRET', 'new-secret');
        const attempt = await start('?callback=/one');
        await expect(callback(attempt)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.handleTeslaCallback).toHaveBeenCalledWith(expect.objectContaining({ teslaApp: 'tesla:gridsquirrel' }));

        // The old app's variables do not satisfy a gridsquirrel attempt.
        const second = await start('?callback=/two');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_SECRET', '');
        mocks.handleTeslaCallback.mockClear();
        const res = await callback(second);
        expect(res.status).toBe(500);
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
    });

    it('keeps mobile PKCE metadata when a web login starts and completes in the same browser', async () => {
        const mobile = await start(`?mobile_challenge=${'A'.repeat(43)}&mobile_state=${'B'.repeat(32)}`);
        const web = await start('?callback=/web');
        await expect(callback(web)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        const response = await callback(mobile);
        expect(response.headers.get('location')).toContain('code=opaque-handoff-code');
        expect(mocks.createMobileLoginHandoff).toHaveBeenCalledWith(expect.objectContaining({
            codeChallenge: 'A'.repeat(43), appState: 'B'.repeat(32),
        }));
    });

    it('does not clear a second attempt when the first fails nonce validation', async () => {
        const first = await start('');
        const second = await start('?callback=/two');
        const failed = await callback({ ...first, code: 'wrong-nonce' });
        expect(failed.status).toBe(401);
        expect(jar.has(loginAttemptCookieName(second.state) ?? '')).toBe(true);
        await expect(callback(second)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
        expect(mocks.redirect).toHaveBeenLastCalledWith('/two');
    });

    it('never falls back to unrelated legacy mobile metadata for a missing v2 attempt', async () => {
        jar.set('auth_state', 'legacy-state');
        jar.set('auth_mobile_state', 'B'.repeat(32));
        const missing = await callback({ state: 'v2.' + 'a'.repeat(32), code: 'unused' });
        expect(missing.status).toBe(401);
        expect(missing.headers.get('location')).toBeNull();
        expect(jar.get('auth_state')).toBe('legacy-state');
        expect(jar.get('auth_mobile_state')).toBe('B'.repeat(32));
        expect(mocks.handleTeslaCallback).toHaveBeenCalledWith(expect.objectContaining({ savedState: '', savedNonce: '' }));
    });

    // ASWebAuthenticationSession only closes on a pwusage:// redirect. Without the
    // attempt cookie (expired, or a cookieless browser context) the app state is
    // unknown, so the error goes back without one and the app reports it as a
    // failed sign-in instead of stranding the user on a JSON page.
    it.each([
        ['an expired attempt', 'expired'],
        ['a missing attempt cookie', 'missing'],
    ])('returns a mobile sign-in with %s to the app', async (_label, loss) => {
        const attempt = await start(`?mobile_challenge=${'A'.repeat(43)}&mobile_state=${'B'.repeat(32)}`);
        const name = loginAttemptCookieName(attempt.state) ?? '';
        if (loss === 'expired') {
            const data = JSON.parse(jar.get(name) ?? '{}') as Record<string, unknown>;
            jar.set(name, JSON.stringify({ ...data, expiresAt: Date.now() - 1 }));
        } else {
            jar.delete(name);
        }
        const response = await callback(attempt);
        const location = new URL(response.headers.get('location') ?? 'invalid:');
        expect(location.protocol).toBe('pwusage:');
        expect(Object.fromEntries(location.searchParams)).toEqual({ error: 'state_mismatch' });
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
        expect(jar.has(name)).toBe(false);
    });

    it('returns a denied mobile sign-in without its cookie to the app', async () => {
        const attempt = await start(`?mobile_challenge=${'A'.repeat(43)}&mobile_state=${'B'.repeat(32)}`);
        jar.delete(loginAttemptCookieName(attempt.state) ?? '');
        const response = await GET(new NextRequest(`https://pwusage.test/auth/tesla-callback?error=access_denied&state=${attempt.state}`));
        expect(response.headers.get('location')).toBe('pwusage://auth/callback?error=access_denied');
    });

    it('keeps a web sign-in without its cookie on the JSON error', async () => {
        const attempt = await start('');
        jar.delete(loginAttemptCookieName(attempt.state) ?? '');
        const response = await callback(attempt);
        expect(response.status).toBe(401);
        expect(response.headers.get('location')).toBeNull();
    });

    it('consumes only a denied attempt and leaves another attempt usable', async () => {
        const denied = await start('');
        const second = await start('');
        const response = await GET(new NextRequest(`https://pwusage.test/auth/tesla-callback?error=access_denied&state=${denied.state}`));
        expect(response.status).toBe(400);
        expect(jar.has(loginAttemptCookieName(denied.state) ?? '')).toBe(false);
        expect(jar.has(loginAttemptCookieName(second.state) ?? '')).toBe(true);
    });

    it('keeps two native handoffs bound to their own PKCE challenge and app state', async () => {
        const first = await start(`?mobile_challenge=${'A'.repeat(43)}&mobile_state=${'B'.repeat(32)}`);
        const second = await start(`?mobile_challenge=${'C'.repeat(43)}&mobile_state=${'D'.repeat(32)}`);
        for (const [attempt, challenge, appState] of [
            [second, 'C'.repeat(43), 'D'.repeat(32)],
            [first, 'A'.repeat(43), 'B'.repeat(32)],
        ] as const) {
            const response = await callback(attempt);
            expect(response.headers.get('location')).toContain(`state=${appState}`);
            expect(mocks.createMobileLoginHandoff).toHaveBeenLastCalledWith(expect.objectContaining({
                codeChallenge: challenge, appState,
            }));
        }
    });

    it('rejects an expired attempt without trusting legacy cookies', async () => {
        const attempt = await start('');
        const name = loginAttemptCookieName(attempt.state) ?? '';
        const data = JSON.parse(jar.get(name) ?? '{}') as Record<string, unknown>;
        jar.set(name, JSON.stringify({ ...data, expiresAt: Date.now() - 1 }));
        jar.set('auth_state', attempt.state);
        expect((await callback(attempt)).status).toBe(401);
        expect(jar.has(name)).toBe(false);
        expect(jar.get('auth_state')).toBe(attempt.state);
    });

    it('ignores speculative callback requests without consuming an attempt', async () => {
        const attempt = await start('');
        mocks.cookies.mockClear();
        const response = await GET(new NextRequest(
            `https://pwusage.test/auth/tesla-callback?${new URLSearchParams(attempt)}`,
            { headers: { 'next-router-prefetch': '1' } },
        ));
        expect(response.status).toBe(204);
        expect(mocks.cookies).not.toHaveBeenCalled();
        expect(jar.has(loginAttemptCookieName(attempt.state) ?? '')).toBe(true);
    });

    it('redirects a production callback alias before reading or consuming cookies', async () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        const response = await GET(new NextRequest('https://alias.vercel.app/auth/tesla-callback?code=abc&state=xyz'));
        expect(response.headers.get('location')).toBe('https://pwusage.fm.rodeo/auth/tesla-callback?code=abc&state=xyz');
        expect(mocks.cookies).not.toHaveBeenCalled();
    });
    describe('during the domain move', () => {
        beforeEach(() => {
            mocks.cookies.mockResolvedValue({ get: mocks.getCookie, set: mocks.cookieSet, delete: mocks.cookieDelete });
            mocks.getCookie.mockImplementation((name: string) => name === 'auth_state' ? { value: 'xyz' } : undefined);
            mocks.handleTeslaCallback.mockResolvedValue({ status: 'state-mismatch' });
            vi.stubEnv('VERCEL_ENV', 'production');
            vi.stubEnv('PUBLIC_TESLA_OAUTH_CLIENT_ID', 'prod-id');
            vi.stubEnv('TESLA_OAUTH_SECRET', 'prod-secret');
            vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://beta.gridsquirrel.app');
            vi.stubEnv('LEGACY_APP_URL', 'https://pwusagebeta.fm.rodeo');
        });

        it('finishes an in-flight sign-in on the old host with the old host redirect_uri', async () => {
            const response = await GET(new NextRequest('https://pwusagebeta.fm.rodeo/auth/tesla-callback?code=abc&state=xyz'));
            expect(response.status).not.toBe(307);
            expect(mocks.handleTeslaCallback).toHaveBeenCalledWith(expect.objectContaining({
                callbackUrl: 'https://pwusagebeta.fm.rodeo/auth/tesla-callback',
            }));
        });

        it('still bounces an unrelated alias to the canonical login origin', async () => {
            const response = await GET(new NextRequest('https://alias.vercel.app/auth/tesla-callback?code=abc&state=xyz'));
            expect(response.headers.get('location')).toBe('https://pwusage.fm.rodeo/auth/tesla-callback?code=abc&state=xyz');
            expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
        });

        it('keeps the production redirect on the old host when the move is off', async () => {
            vi.stubEnv('LEGACY_APP_URL', '');
            const response = await GET(new NextRequest('https://pwusagebeta.fm.rodeo/auth/tesla-callback?code=abc&state=xyz'));
            expect(response.headers.get('location')).toBe('https://pwusage.fm.rodeo/auth/tesla-callback?code=abc&state=xyz');
        });
    });
});

describe('GET /auth/tesla-callback connecting from the signed-in app', () => {
    const summary = (id: string, over: Record<string, unknown> = {}) => ({ id, isActive: true, confirmedEmail: null, isEmpty: true, ...over });
    const STATE = `v2.m.${'c'.repeat(32)}`;
    const MOBILE_STATE = 'B'.repeat(32);
    const request = () => new NextRequest(`http://localhost:5173/auth/tesla-callback?code=abc&state=${STATE}`);
    const attemptCookie = (fields: Record<string, unknown>) => {
        const value = JSON.stringify({
            nonce: 'b'.repeat(32), loginId: '00000000-0000-4000-8000-000000000000', expiresAt: Date.now() + 60_000,
            mobileAttemptId: '9b47b05a-3f0b-498e-b604-9e43fa7df015', mobileChallenge: 'A'.repeat(43), mobileState: MOBILE_STATE,
            ...fields,
        });
        mocks.getCookie.mockImplementation((name: string) => name === loginAttemptCookieName(STATE) ? { value } : undefined);
    };
    // The cookie names only the ticket; the claim says whose it is.
    const withMobileAttempt = (userId: string, sessionVersion = 4) => {
        attemptCookie({ connectTicket: 'raw-ticket' });
        mocks.claimTicket.mockResolvedValue({ ok: true, userId, sessionVersion, sessionId: 'sid', originalIat: 123 });
    };
    const success = (userId: string) => ({ status: 'success', siteIds: ['site-1'], roles: ['user'], userId });
    const location = (response: Response) => new URL(response.headers.get('location') ?? '');
    const accountIs = (id: string, over: Record<string, unknown> = {}) => {
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.getConnectAccountSummary.mockImplementation(async (userId: string) => userId === id ? summary(id, over) : null);
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('DEV_TESLA_CLIENT_ID', 'client-123');
        vi.stubEnv('DEV_TESLA_CLIENT_SECRET', 'secret-123');
        mocks.cookies.mockResolvedValue({ get: mocks.getCookie, set: mocks.cookieSet, delete: mocks.cookieDelete });
        mocks.getCurrentSession.mockResolvedValue(null);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        mocks.getCookie.mockReset();
    });

    it("connects the ticket's account and hands off its session", async () => {
        withMobileAttempt('user-1');
        accountIs('user-1', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-1'));
        const response = await GET(request());
        expect(mocks.handleTeslaCallback).toHaveBeenCalledWith(expect.objectContaining({ createAccount: false }));
        expect(mocks.foldEmptyAccount).not.toHaveBeenCalled();
        expect(mocks.createMobileLoginHandoff).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1', appState: MOBILE_STATE }));
        expect(location(response).protocol).toBe('pwusage:');
        expect(location(response).searchParams.get('code')).toBe('opaque-handoff-code');
        expect(location(response).searchParams.get('state')).toBe(MOBILE_STATE);
        expect(mocks.cookieSet).not.toHaveBeenCalledWith('connect_notice', expect.anything(), expect.anything());
        expect(mocks.redirect).not.toHaveBeenCalled();
    });

    it('folds an empty ticket account into the Tesla account and hands off the fold target', async () => {
        withMobileAttempt('empty-h');
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.foldEmptyAccount.mockResolvedValue({ ok: true, targetSessionVersion: 9 });
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l'));
        const response = await GET(request());
        expect(mocks.handleTeslaCallback).toHaveBeenCalledWith(expect.objectContaining({ createAccount: true }));
        expect(mocks.foldEmptyAccount).toHaveBeenCalledWith({
            from: 'empty-h', into: 'tesla-l', expectedFromSessionVersion: 4, sourceSession: { sessionId: 'sid', originalIat: 123 },
        });
        expect(mocks.createMobileLoginHandoff).toHaveBeenCalledWith(expect.objectContaining({ userId: 'tesla-l' }));
        expect(location(response).searchParams.get('code')).toBe('opaque-handoff-code');
    });

    it('fences a same-account reconnect handoff on the ticket session version', async () => {
        withMobileAttempt('user-1');
        accountIs('user-1', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-1'));
        await GET(request());
        expect(mocks.createMobileLoginHandoff).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1', expectedSessionVersion: 4, allowNoSites: true, continuation: { sessionId: 'sid', originalIat: 123 } }));
    });

    it('uses the locked target version and a fresh session for a fold', async () => {
        withMobileAttempt('empty-h');
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.foldEmptyAccount.mockResolvedValue({ ok: true, targetSessionVersion: 9 });
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l'));
        await GET(request());
        expect(mocks.createMobileLoginHandoff).toHaveBeenCalledWith(expect.objectContaining({
            userId: 'tesla-l', expectedSessionVersion: 9,
        }));
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalledWith(expect.objectContaining({ continuation: expect.anything() }));
    });

    it('ends the connect when the account signed out everywhere before the handoff was written', async () => {
        withMobileAttempt('user-1');
        accountIs('user-1', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-1'));
        mocks.createMobileLoginHandoff.mockRejectedValueOnce(Object.assign(new Error('stale'), { code: 'stale_session' }));
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_unavailable');
        expect(location(response).searchParams.get('code')).toBeNull();
    });

    it('hands off a zero-site fold target so the app lands on no sites as that account', async () => {
        withMobileAttempt('empty-h');
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.foldEmptyAccount.mockResolvedValue({ ok: true, targetSessionVersion: 9 });
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'success', siteIds: [], roles: ['user'], userId: 'tesla-l' });
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBeNull();
        expect(location(response).searchParams.get('code')).toBe('opaque-handoff-code');
        expect(mocks.createMobileLoginHandoff).toHaveBeenCalledWith(expect.objectContaining({ userId: 'tesla-l', siteIds: [], allowNoSites: true }));
    });

    it('returns connect_refused with the reason when the Tesla login belongs to another confirmed account', async () => {
        withMobileAttempt('empty-h');
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) =>
            id === 'empty-h' ? summary(id) : summary(id, { confirmedEmail: 'jane@example.com', isEmpty: false }));
        mocks.handleTeslaCallback.mockResolvedValue(success('owner-l'));
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_refused');
        expect(location(response).searchParams.get('reason')).toBe('owned_by_confirmed_account');
        expect(location(response).searchParams.get('state')).toBe(MOBILE_STATE);
        expect(location(response).toString()).not.toContain('example.com');
        expect(mocks.foldEmptyAccount).not.toHaveBeenCalled();
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
        expect(mocks.cookieSet).not.toHaveBeenCalledWith('connect_notice', expect.anything(), expect.anything());
    });

    it('returns connect_refused when a non-empty ticket account meets a Tesla login with no account', async () => {
        withMobileAttempt('user-1');
        accountIs('user-1', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue({ status: 'no-account' });
        const response = await GET(request());
        expect(location(response).searchParams.get('reason')).toBe('signed_in_account_not_empty');
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
    });

    it('rejects a local logout during the Tesla exchange before connecting', async () => {
        withMobileAttempt('user-1');
        accountIs('user-1', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-1'));
        mocks.live.mockResolvedValueOnce(false);
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
        expect(mocks.foldEmptyAccount).not.toHaveBeenCalled();
    });

    it('refuses when the account signed out everywhere during the Tesla exchange', async () => {
        withMobileAttempt('user-1');
        accountIs('user-1', { isEmpty: false });
        mocks.getAuthState.mockResolvedValueOnce({ isActive: true, sessionVersion: 4, roles: ['user'] })
            .mockResolvedValue({ isActive: true, sessionVersion: 5, roles: ['user'] });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-1'));
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
    });

    it('refuses a fold whose account signed out everywhere before the fold landed', async () => {
        withMobileAttempt('empty-h');
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.foldEmptyAccount.mockResolvedValue({ ok: false, reason: 'stale_session' });
        mocks.handleTeslaCallback.mockResolvedValue(success('tesla-l'));
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
    });

    it('refuses before the Tesla exchange when the ticket account is already stale', async () => {
        withMobileAttempt('user-1', 3);
        accountIs('user-1');
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
    });

    it('refuses a forged mobile attempt that names an account without a ticket', async () => {
        attemptCookie({ connectUserId: 'empty-h', connectSessionVersion: 4 });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.getConnectAccountSummary.mockImplementation(async (id: string) => summary(id));
        mocks.handleTeslaCallback.mockResolvedValue(success('attacker-l'));
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
        expect(mocks.foldEmptyAccount).not.toHaveBeenCalled();
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
    });

    it('refuses when the ticket was already claimed at callback', async () => {
        attemptCookie({ connectTicket: 'raw-ticket' });
        mocks.claimTicket.mockResolvedValue({ ok: false, reason: 'used' });
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
    });

    it('refuses a connect attempt after the switch was turned off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        withMobileAttempt('user-1');
        accountIs('user-1', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-1'));
        const response = await GET(request());
        expect(location(response).searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.handleTeslaCallback).not.toHaveBeenCalled();
        expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
    });

    it('claims the ticket once at callback and logs it as redeemed', async () => {
        withMobileAttempt('user-1');
        accountIs('user-1', { isEmpty: false });
        mocks.handleTeslaCallback.mockResolvedValue(success('user-1'));
        await GET(request());
        expect(mocks.claimTicket).toHaveBeenCalledTimes(1);
        expect(mocks.claimTicket).toHaveBeenCalledWith('raw-ticket');
    });

    describe('a plain Tesla sign-in from the app (no ticket)', () => {
        it('switch on, an account with a confirmed email: no handoff, the app is told to sign in by email or passkey', async () => {
            attemptCookie({});
            accountIs('owner-1', { confirmedEmail: 'jane@example.com', isEmpty: false });
            mocks.handleTeslaCallback.mockResolvedValue(success('owner-1'));
            const response = await GET(request());
            expect(location(response).protocol).toBe('pwusage:');
            expect(location(response).searchParams.get('error')).toBe('account_sign_in_required');
            expect(location(response).searchParams.get('state')).toBe(MOBILE_STATE);
            expect(location(response).searchParams.get('code')).toBeNull();
            expect(mocks.createMobileLoginHandoff).not.toHaveBeenCalled();
            expect(mocks.cookieSet).not.toHaveBeenCalledWith('site_auth', expect.anything(), expect.anything());
        });

        it('switch on, an account with no confirmed email still signs in with Tesla', async () => {
            attemptCookie({});
            accountIs('tesla-only', { isEmpty: false });
            mocks.handleTeslaCallback.mockResolvedValue(success('tesla-only'));
            const response = await GET(request());
            expect(location(response).searchParams.get('code')).toBe('opaque-handoff-code');
            expect(mocks.createMobileLoginHandoff).toHaveBeenCalledWith(expect.objectContaining({ userId: 'tesla-only' }));
        });

        it('switch off, a confirmed account still signs in with Tesla and the account is not read', async () => {
            vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
            attemptCookie({});
            accountIs('owner-1', { confirmedEmail: 'jane@example.com', isEmpty: false });
            mocks.handleTeslaCallback.mockResolvedValue(success('owner-1'));
            const response = await GET(request());
            expect(location(response).searchParams.get('code')).toBe('opaque-handoff-code');
            expect(mocks.getConnectAccountSummary).not.toHaveBeenCalled();
        });
    });
});
