import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { loginAttemptCookieName, readLoginAttempt } from '@/lib/tesla-login-attempt';
const mocks = vi.hoisted(() => ({
    cookies: vi.fn(), redirect: vi.fn((path: string) => { throw Object.assign(new Error('Redirect'), { digest: `NEXT_REDIRECT;replace;${path};307;` }); }), cookieSet: vi.fn(), cookieDelete: vi.fn(),
    getAll: vi.fn((): { name: string; value: string }[] => []),
    getCurrentUser: vi.fn(async (): Promise<{ id: string } | null> => null),
    claim: vi.fn(),
    consume: vi.fn(),
    getAuthState: vi.fn(),
    logEvent: vi.fn(),
}));
vi.mock('@/lib/observability', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/observability')>();
    return { ...actual, logEvent: ((...args: Parameters<typeof actual.logEvent>) => { mocks.logEvent(...args); return actual.logEvent(...args); }) as typeof actual.logEvent };
});
vi.mock('@/lib/accounts/mobile-connect-ticket-repo', () => ({ peekMobileConnectTicket: mocks.claim, claimMobileConnectTicket: mocks.consume }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getAuthState = mocks.getAuthState; } }));
vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser }));
import { GET } from './route';
async function startLogin(request: NextRequest) {
    await expect(GET(request)).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });
}
beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('DEV_TESLA_CLIENT_ID', 'tesla-client-id');
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:5173');
    mocks.getAll.mockReturnValue([]);
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.cookies.mockResolvedValue({ set: mocks.cookieSet, delete: mocks.cookieDelete, getAll: mocks.getAll });
});
afterEach(() => vi.unstubAllEnvs());
function issuedAttempt() {
    const authorize = new URL(mocks.redirect.mock.calls.at(-1)?.[0] as string);
    const state = authorize.searchParams.get('state') ?? '';
    const name = loginAttemptCookieName(state);
    const write = mocks.cookieSet.mock.calls.find(call => call[0] === name);
    if (!write) throw new Error('No attempt cookie');
    const attempt = readLoginAttempt(write[1] as string);
    if (!attempt) throw new Error('Invalid attempt cookie');
    return { authorize, state, attempt, options: write[2] as Record<string, unknown> };
}
describe('GET /login', () => {
    it('binds state, nonce, destination and mobile PKCE metadata to one expiring cookie', async () => {
        const challenge = 'A'.repeat(43);
        const mobileState = 'B'.repeat(32);
        await startLogin(new NextRequest(`http://localhost:5173/login?callback=/settings&mobile_challenge=${challenge}&mobile_state=${mobileState}`));
        const { authorize, state, attempt, options } = issuedAttempt();
        expect(state).toMatch(/^v2\.m\.[a-f0-9]{32}$/);
        expect(attempt).toMatchObject({ callback: '/settings', mobileChallenge: challenge, mobileState });
        expect(attempt.mobileAttemptId).toMatch(/^[a-f0-9-]{36}$/);
        expect(authorize.searchParams.get('nonce')).toBe(attempt.nonce);
        expect(authorize.searchParams.get('client_id')).toBe('tesla-client-id');
        expect(authorize.searchParams.get('redirect_uri')).toBe('http://localhost:5173/auth/tesla-callback');
        expect(authorize.searchParams.get('prompt_missing_scopes')).toBe('true');
        expect(authorize.searchParams.has('prompt')).toBe(false);
        expect(options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600 });
        expect(mocks.cookieSet).toHaveBeenCalledTimes(1);
        expect(mocks.cookieDelete).not.toHaveBeenCalled();
    });
    it('never overwrites or clears another attempt', async () => {
        await startLogin(new NextRequest('http://localhost:5173/login'));
        const first = issuedAttempt();
        await startLogin(new NextRequest('http://localhost:5173/login'));
        const second = issuedAttempt();
        expect(first.state).not.toBe(second.state);
        expect(first.attempt.nonce).not.toBe(second.attempt.nonce);
        expect(mocks.cookieSet.mock.calls[0][0]).not.toBe(mocks.cookieSet.mock.calls[1][0]);
        expect(mocks.cookieDelete).not.toHaveBeenCalled();
    });
    it.each(['//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:alert(1)', '/bad\npath', '/' + 'a'.repeat(3072)])(
        'does not store unsafe or oversized destination %s', async callback => {
            await startLogin(new NextRequest(`http://localhost:5173/login?callback=${encodeURIComponent(callback)}`));
            expect(issuedAttempt().attempt.callback).toBeUndefined();
        });
    it('preserves long /oauth/authorize callbacks under the 3072-char cap', async () => {
        const longOAuthCallback = `/oauth/authorize?client_id=${encodeURIComponent('https://client.example.com/oauth/client.json')}&state=${'x'.repeat(1200)}`;
        await startLogin(new NextRequest(`http://localhost:5173/login?callback=${encodeURIComponent(longOAuthCallback)}`));
        expect(issuedAttempt().attempt.callback).toBe(longOAuthCallback);
    });
    it('rejects malformed mobile parameters without issuing cookies', async () => {
        const response = await GET(new NextRequest('http://localhost:5173/login?mobile_challenge=bad&mobile_state=bad'));
        expect(response.status).toBe(400);
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });
    it.each(['', '   '])('fails cleanly when the client id is missing or blank', async clientId => {
        vi.stubEnv('DEV_TESLA_CLIENT_ID', clientId);
        const response = await GET(new NextRequest('http://localhost:5173/login'));
        expect(response.status).toBe(500);
        expect(mocks.cookieSet).not.toHaveBeenCalled();
        expect(mocks.cookieDelete).not.toHaveBeenCalled();
    });
    it("authorize URL uses the consent app's client id", async () => {
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_CLIENT_ID', 'new-id');
        await startLogin(new NextRequest('http://localhost:5173/login'));
        const { authorize, attempt } = issuedAttempt();
        expect(authorize.searchParams.get('client_id')).toBe('new-id');
        expect(attempt.teslaApp).toBe('tesla:gridsquirrel');
    });
    it('records the legacy app on attempts when no consent app is configured', async () => {
        await startLogin(new NextRequest('http://localhost:5173/login'));
        expect(issuedAttempt().attempt.teslaApp).toBe('tesla:pwusage');
    });
    it('login fails cleanly when the consent app has no credentials', async () => {
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_CLIENT_ID', '');
        const web = await GET(new NextRequest('http://localhost:5173/login'));
        expect(web.status).toBe(500);
        expect(await web.json()).toEqual({ error: 'Server misconfigured' });
        const mobile = await GET(new NextRequest(`http://localhost:5173/login?mobile_challenge=${'A'.repeat(43)}&mobile_state=${'B'.repeat(32)}`));
        expect(new URL(mobile.headers.get('location') ?? '').searchParams.get('error')).toBe('login_unavailable');
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });
    it('names the consent app on the started event', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_CLIENT_ID', 'new-id');
        await startLogin(new NextRequest('http://localhost:5173/login'));
        expect(info.mock.calls.find(call => call[0] === 'tesla.sign-in.started')?.[1]).toMatchObject({ teslaApp: 'tesla:gridsquirrel' });
        info.mockRestore();
    });
    it.each([
        ['missing_credentials', { TESLA_CONSENT_APP: 'tesla:gridsquirrel', DEV_TESLA_GRIDSQUIRREL_CLIENT_ID: '' }, { teslaApp: 'tesla:gridsquirrel' }],
        ['unknown_consent_app', { TESLA_CONSENT_APP: 'tesla:nope' }, {}],
    ])('logs tesla.sign-in.misconfigured (%s)', async (reason, env, extra) => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
        await GET(new NextRequest('http://localhost:5173/login'));
        expect(error.mock.calls.find(call => call[0] === 'tesla.sign-in.misconfigured')?.[1])
            .toMatchObject({ reason, loginKind: 'web', ...extra });
        error.mockRestore();
    });
    it('login fails cleanly when TESLA_CONSENT_APP is unknown', async () => {
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:nope');
        const response = await GET(new NextRequest('http://localhost:5173/login'));
        expect(response.status).toBe(500);
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });
    it('returns a mobile configuration error to the fixed app callback', async () => {
        vi.stubEnv('DEV_TESLA_CLIENT_ID', '');
        const response = await GET(new NextRequest(`http://localhost:5173/login?mobile_challenge=${'A'.repeat(43)}&mobile_state=${'B'.repeat(32)}`));
        const location = new URL(response.headers.get('location') ?? '');
        expect(location.protocol).toBe('pwusage:');
        expect(location.searchParams.get('error')).toBe('login_unavailable');
        expect(location.searchParams.get('state')).toBe('B'.repeat(32));
    });
    it.each(['next-router-prefetch', 'purpose', 'sec-purpose'])('ignores speculative %s requests', async header => {
        const response = await GET(new NextRequest('http://localhost:5173/login', { headers: { [header]: 'prefetch' } }));
        expect(response.status).toBe(204);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(mocks.cookies).not.toHaveBeenCalled();
        expect(mocks.redirect).not.toHaveBeenCalled();
    });
    it('canonicalizes production aliases before creating cookies and preserves parameters', async () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        const response = await GET(new NextRequest('https://deployment.vercel.app/login?callback=%2Fproducts'));
        expect(response.headers.get('location')).toBe('https://pwusage.fm.rodeo/login?callback=%2Fproducts');
        expect(mocks.cookies).not.toHaveBeenCalled();
    });
    it('pins the production callback even with a misconfigured public URL', async () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('PUBLIC_TESLA_OAUTH_CLIENT_ID', 'prod-id');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://wrong.example');
        await startLogin(new NextRequest('https://pwusage.fm.rodeo/login'));
        expect(issuedAttempt().authorize.searchParams.get('client_id')).toBe('prod-id');
        expect(issuedAttempt().authorize.searchParams.get('redirect_uri')).toBe('https://pwusage.fm.rodeo/auth/tesla-callback');
        expect(issuedAttempt().options.secure).toBe(true);
    });
    it('bounds sequential pending attempts without deleting existing attempts', async () => {
        mocks.getAll.mockReturnValue(Array.from({ length: 8 }, (_, i) => ({
            name: `auth_attempt_${i.toString(16).padStart(32, '0')}`, value: 'existing',
        })));
        const response = await GET(new NextRequest('http://localhost:5173/login'));
        expect(response.status).toBe(429);
        expect(response.headers.get('retry-after')).toBe('600');
        expect(mocks.cookieSet).not.toHaveBeenCalled();
        expect(mocks.cookieDelete).not.toHaveBeenCalled();
    });
});

describe('GET /login with the accounts sign-in switch on', () => {
    const signInRedirect = (callback?: string) => ({
        digest: `NEXT_REDIRECT;replace;/sign-in${callback ? `?callback=${encodeURIComponent(callback)}` : ''};307;`,
    });
    beforeEach(() => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    });
    it('sends a signed-out web visitor to /sign-in with the same callback', async () => {
        await expect(GET(new NextRequest('http://localhost:5173/login?callback=/settings')))
            .rejects.toMatchObject(signInRedirect('/settings'));
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });
    it('sends a signed-out visitor to /sign-in without a callback when none was given', async () => {
        await expect(GET(new NextRequest('http://localhost:5173/login')))
            .rejects.toMatchObject(signInRedirect());
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });
    it('drops an unsafe callback rather than passing it to /sign-in', async () => {
        await expect(GET(new NextRequest(`http://localhost:5173/login?callback=${encodeURIComponent('//evil.com')}`)))
            .rejects.toMatchObject(signInRedirect());
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });
    it('lets a signed-out account-delete request proceed to Tesla', async () => {
        await expect(GET(new NextRequest('http://localhost:5173/login?callback=/account-delete')))
            .rejects.toMatchObject({ digest: expect.stringContaining('https://') });
        expect(mocks.cookieSet).toHaveBeenCalledTimes(1);
    });
    it('lets a signed-out mobile login proceed to Tesla', async () => {
        await expect(GET(new NextRequest(`http://localhost:5173/login?mobile_challenge=${'A'.repeat(43)}&mobile_state=${'B'.repeat(32)}`)))
            .rejects.toMatchObject({ digest: expect.stringContaining('https://') });
        expect(mocks.cookieSet).toHaveBeenCalledTimes(1);
    });
    it('sends a signed-in visitor to Tesla to connect or reconnect', async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: 'user-1' });
        await startLogin(new NextRequest('http://localhost:5173/login?callback=/settings'));
        expect(issuedAttempt().attempt.callback).toBe('/settings');
        // The callback connects only if this same account is still signed in when Tesla returns.
        expect(issuedAttempt().attempt.connectUserId).toBe('user-1');
    });
    it('binds no account to a signed-out account-delete or mobile attempt', async () => {
        await startLogin(new NextRequest('http://localhost:5173/login?callback=/account-delete'));
        expect(issuedAttempt().attempt).not.toHaveProperty('connectUserId');
    });
    it('keeps the Tesla redirect unchanged when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        await startLogin(new NextRequest('http://localhost:5173/login?callback=/settings'));
        expect(issuedAttempt().authorize.origin).toBe('https://auth.tesla.com');
        expect(mocks.getCurrentUser).not.toHaveBeenCalled();
        expect(issuedAttempt().attempt).not.toHaveProperty('connectUserId');
    });
});

describe('GET /login with a mobile connect ticket', () => {
    const challenge = 'A'.repeat(43);
    const mobileState = 'B'.repeat(32);
    const url = (extra = '') =>
        `http://localhost:5173/login?mobile_challenge=${challenge}&mobile_state=${mobileState}&connect_ticket=secret-ticket-value${extra}`;
    const loggedEvents = () => mocks.logEvent.mock.calls.map(call => ({ name: call[1] as string, fields: call[2] as Record<string, unknown> }));
    beforeEach(() => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mocks.claim.mockResolvedValue({ ok: true, userId: 'user-1', sessionVersion: 4 });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
    });
    it("binds a mobile attempt to the ticket, not to an account", async () => {
        await startLogin(new NextRequest(url()));
        expect(mocks.claim).toHaveBeenCalledWith('secret-ticket-value');
        expect(issuedAttempt().attempt).toMatchObject({ connectTicket: 'secret-ticket-value', mobileState });
        expect(issuedAttempt().attempt).not.toHaveProperty('connectUserId');
        expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('secret-ticket-value');
    });
    it('does not consume the ticket on /login so a reload still works', async () => {
        await startLogin(new NextRequest(url()));
        await startLogin(new NextRequest(url()));
        expect(mocks.consume).not.toHaveBeenCalled();
        expect(mocks.claim).toHaveBeenCalledTimes(2);
    });
    it.each(['unknown', 'used', 'expired'] as const)(
        'refuses a used, expired or unknown ticket with connect_unavailable and never redirects to Tesla (%s)', async reason => {
            mocks.claim.mockResolvedValue({ ok: false, reason });
            const response = await GET(new NextRequest(url()));
            const location = new URL(response.headers.get('location') ?? '');
            expect(location.protocol).toBe('pwusage:');
            expect(location.searchParams.get('error')).toBe('connect_unavailable');
            expect(location.searchParams.get('state')).toBe(mobileState);
            expect(mocks.redirect).not.toHaveBeenCalled();
            expect(mocks.cookieSet).not.toHaveBeenCalled();
            expect(loggedEvents().find(event => event.name === 'accounts.mobile-connect-ticket.rejected')?.fields).toEqual({ reason });
        });
    it.each([
        { isActive: true, sessionVersion: 5, roles: [] },
        { isActive: false, sessionVersion: 4, roles: [] },
        null,
    ])('refuses a ticket whose session_version moved on', async state => {
        mocks.getAuthState.mockResolvedValue(state);
        const response = await GET(new NextRequest(url()));
        expect(new URL(response.headers.get('location') ?? '').searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });
    it('ignores connect_ticket on a web login', async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: 'web-user' });
        await startLogin(new NextRequest('http://localhost:5173/login?connect_ticket=tick'));
        expect(mocks.claim).not.toHaveBeenCalled();
        expect(issuedAttempt().attempt).toMatchObject({ connectUserId: 'web-user' });
        expect(issuedAttempt().attempt).not.toHaveProperty('connectTicket');
    });
    it('refuses a mobile connect_ticket with connect_unavailable when the switch is off, never a plain Tesla sign-in', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        const response = await GET(new NextRequest(url()));
        expect(new URL(response.headers.get('location') ?? '').searchParams.get('error')).toBe('connect_unavailable');
        expect(new URL(response.headers.get('location') ?? '').searchParams.get('state')).toBe(mobileState);
        expect(mocks.claim).not.toHaveBeenCalled();
        expect(mocks.redirect).not.toHaveBeenCalled();
        expect(mocks.cookieSet).not.toHaveBeenCalled();
        expect(loggedEvents().find(event => event.name === 'accounts.mobile-connect-ticket.rejected')?.fields).toEqual({ reason: 'unknown' });
    });
    it('refuses an empty mobile connect_ticket instead of falling through to a plain sign-in', async () => {
        const response = await GET(new NextRequest(url().replace('secret-ticket-value', '')));
        expect(new URL(response.headers.get('location') ?? '').searchParams.get('error')).toBe('connect_unavailable');
        expect(mocks.redirect).not.toHaveBeenCalled();
        expect(mocks.cookieSet).not.toHaveBeenCalled();
        expect(loggedEvents().find(event => event.name === 'accounts.mobile-connect-ticket.rejected')?.fields).toEqual({ reason: 'unknown' });
    });
});
