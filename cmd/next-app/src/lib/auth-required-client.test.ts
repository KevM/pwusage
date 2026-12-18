// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { startVisiblePolling } from './use-visible-polling';
import {
    __resetAuthRequiredForTests,
    classifyAuthResponse,
    checkAuthAfterFailure,
    getAuthRequired,
    getAuthRequiredSnapshot,
    installAuthFetchInterceptor,
    isAuthGatedPath,
    reportAuthRequired,
    subscribeAuthRequired,
} from './auth-required-client';

describe('auth-required client', () => {
    afterEach(() => {
        __resetAuthRequiredForTests();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('classifies allowlisted site 401 responses', async () => {
        expect(await classifyAuthResponse('/api/site/x/live', new Response(null, { status: 401 }))).toBe('session-expired');
    });

    it('classifies the gate reasons on 409 and keeps the old Tesla shape', async () => {
        const url = '/api/auth/status';
        expect(await classifyAuthResponse(url, Response.json({ code: 'EMAIL_CONFIRMATION_REQUIRED', reason: 'email-unconfirmed' }, { status: 409 }))).toBe('email-unconfirmed');
        expect(await classifyAuthResponse(url, Response.json({ code: 'TESLA_CONNECTION_REQUIRED', reason: 'tesla-connect' }, { status: 409 }))).toBe('tesla-connect');
        expect(await classifyAuthResponse(url, Response.json({ code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409 }))).toBe('tesla-reconnect');
    });

    it('classifies Tesla connection failures', async () => {
        expect(await classifyAuthResponse('/api/site/x/live', Response.json({ code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409 }))).toBe('tesla-reconnect');
        expect(await classifyAuthResponse('/api/site/x/live', Response.json({ error: 'needs_reauth' }, { status: 409 }))).toBe('tesla-reconnect');
        expect(await classifyAuthResponse('/api/site/x/live', Response.json({ error: 'Unauthorized' }, { status: 403 }))).toBe('session-expired');
    });

    it('ignores unrelated site conflicts, APIs and cross-origin responses', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://app.test' } });
        expect(await classifyAuthResponse('/api/site/x/live', Response.json({ code: 'OTHER' }, { status: 409 }))).toBeNull();
        expect(await classifyAuthResponse('/api/announcements', new Response(null, { status: 401 }))).toBeNull();
        expect(await classifyAuthResponse('https://other.test/api/site/x/live', new Response(null, { status: 401 }))).toBeNull();
        expect(await classifyAuthResponse('/api/site/x/live', Response.json({ error: 'Forbidden' }, { status: 403 }))).toBeNull();
        expect(await classifyAuthResponse('/api/site/x/live', Response.json({ code: 'OTHER' }, { status: 409 }))).toBeNull();
    });

    it('leaves response bodies readable and reports only the first reason', async () => {
        const listener = vi.fn();
        subscribeAuthRequired(listener);
        const win = { location: { origin: 'https://app.test', pathname: '/site/x/live' }, fetch: vi.fn()
            .mockResolvedValueOnce(Response.json({ message: 'usable' }, { status: 401 }))
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockResolvedValueOnce(new Response(null, { status: 401 })) } as unknown as Window;
        installAuthFetchInterceptor(win);
        const first = await win.fetch('/api/site/x/live');
        expect(await first.json()).toEqual({ message: 'usable' });
        await win.fetch('/api/site/y/live');
        await vi.waitFor(() => expect(getAuthRequired()).toBe('session-expired'));
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('returns the site response without waiting for a deferred status probe', async () => {
        let resolveProbe: ((response: Response) => void) | undefined;
        const probe = new Promise<Response>(resolve => { resolveProbe = resolve; });
        const fetch = vi.fn().mockResolvedValueOnce(Response.json({ message: 'usable' }, { status: 401 })).mockReturnValueOnce(probe);
        const win = { location: { origin: 'https://app.test', pathname: '/site/x/live' }, fetch } as unknown as Window;
        installAuthFetchInterceptor(win);
        const response = await win.fetch('/api/site/x/live');
        expect(await response.json()).toEqual({ message: 'usable' });
        expect(getAuthRequired()).toBeNull();
        resolveProbe?.(new Response(null, { status: 401 }));
        await vi.waitFor(() => expect(getAuthRequired()).toBe('session-expired'));
    });

    it('probes status and does not take over for an authorized user without site access', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(new Response(null, { status: 204 }));
        const win = { location: { origin: 'https://app.test', pathname: '/site/x/live' }, fetch } as unknown as Window;
        installAuthFetchInterceptor(win);
        await win.fetch('/api/site/x/live');
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch.mock.calls[1]?.[0]).toBe('/api/auth/status');
        expect(getAuthRequired()).toBeNull();
    });

    it('does not take over for an authorized user when a site reports a broken selected connection', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(Response.json({ code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409 }))
            .mockResolvedValueOnce(new Response(null, { status: 204 }));
        const win = { location: { origin: 'https://app.test', pathname: '/site/x/live' }, fetch } as unknown as Window;
        installAuthFetchInterceptor(win);
        await win.fetch('/api/site/x/live');
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        expect(getAuthRequired()).toBeNull();
    });

    it('takes over only on authoritative status and ignores results after navigation', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(Response.json({ code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409 }))
            .mockResolvedValueOnce(Response.json({ code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409 }));
        const win = { location: { origin: 'https://app.test', pathname: '/site/x/live' }, fetch } as unknown as Window;
        installAuthFetchInterceptor(win);
        await win.fetch('/api/site/x/live');
        await vi.waitFor(() => expect(getAuthRequired()).toBe('tesla-reconnect'));
        __resetAuthRequiredForTests();
        const slow = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }));
        const moving = { location: { origin: 'https://app.test', pathname: '/site/x/live' }, fetch: slow } as unknown as Window;
        installAuthFetchInterceptor(moving);
        moving.location.pathname = '/';
        await moving.fetch('/api/site/x/live');
        expect(getAuthRequired()).toBeNull();
    });

    it('ignores an A visit probe after A to B to A and accepts the next A visit request', async () => {
        let resolveOldProbe: ((response: Response) => void) | undefined;
        const oldProbe = new Promise<Response>(resolve => { resolveOldProbe = resolve; });
        const fetch = vi.fn()
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockReturnValueOnce(oldProbe)
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockResolvedValueOnce(new Response(null, { status: 401 }));
        const win = { location: { origin: 'https://app.test', pathname: '/site/a/live' }, fetch } as unknown as Window;
        let uninstall = installAuthFetchInterceptor(win);
        await win.fetch('/api/site/a/live');
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        win.location.pathname = '/site/b/live';
        uninstall();
        uninstall = installAuthFetchInterceptor(win);
        win.location.pathname = '/site/a/live';
        uninstall();
        uninstall = installAuthFetchInterceptor(win);
        resolveOldProbe?.(new Response(null, { status: 401 }));
        await Promise.resolve();
        await Promise.resolve();
        expect(getAuthRequired()).toBeNull();
        await win.fetch('/api/site/a/live');
        await vi.waitFor(() => expect(getAuthRequired()).toBe('session-expired'));
        uninstall();
    });

    it('on /account-delete only a lost session takes over: email and Tesla gates never hide the deletion form', async () => {
        for (const body of [
            { code: 'EMAIL_CONFIRMATION_REQUIRED', reason: 'email-unconfirmed' },
            { code: 'TESLA_CONNECTION_REQUIRED', reason: 'tesla-connect' },
            { code: 'TESLA_CONNECTION_REQUIRED' },
        ]) {
            __resetAuthRequiredForTests();
            const fetch = vi.fn().mockResolvedValueOnce(Response.json(body, { status: 409 }));
            const win = { location: { origin: 'https://app.test', pathname: '/account-delete' }, fetch } as unknown as Window;
            installAuthFetchInterceptor(win);
            await win.fetch('/api/auth/status');
            await Promise.resolve();
            await Promise.resolve();
            expect(getAuthRequired()).toBeNull();
        }

        __resetAuthRequiredForTests();
        const expired = vi.fn().mockResolvedValueOnce(Response.json({ reason: 'session-expired' }, { status: 401 }));
        const win = { location: { origin: 'https://app.test', pathname: '/account-delete' }, fetch: expired } as unknown as Window;
        installAuthFetchInterceptor(win);
        await win.fetch('/api/auth/status');
        await vi.waitFor(() => expect(getAuthRequired()).toBe('session-expired'));
    });

    it('gates only signed-in page paths', () => {
        for (const path of ['/', '/site/abc', '/site/abc/live', '/products', '/admin', '/admin/users', '/account-delete']) {
            expect(isAuthGatedPath(path), path).toBe(true);
        }
        for (const path of ['/trmnl/manage', '/trmnl/install', '/oauth/authorize', '/no-sites', '/continue', '/login', '/sitemap', '/products-x']) {
            expect(isAuthGatedPath(path), path).toBe(false);
        }
    });

    it.each(['/trmnl/manage', '/trmnl/install'])('does not wrap fetch, probe or take over on %s', async path => {
        const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
        const win = { location: { origin: 'https://app.test', pathname: path }, fetch } as unknown as Window;
        const uninstall = installAuthFetchInterceptor(win);
        expect(win.fetch).toBe(fetch);
        await win.fetch('/api/sites');
        await checkAuthAfterFailure();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(getAuthRequired()).toBeNull();
        uninstall();
    });

    it.each(['/site/abc', '/'])('still takes over after a 401 from /api/sites on %s', async path => {
        const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
        const win = { location: { origin: 'https://app.test', pathname: path }, fetch } as unknown as Window;
        installAuthFetchInterceptor(win);
        await win.fetch('/api/sites');
        await vi.waitFor(() => expect(getAuthRequired()).toBe('session-expired'));
    });

    it('classifies the status 401 reason from the body and defaults to session-expired', async () => {
        expect(await classifyAuthResponse('/api/auth/status', Response.json({ error: 'Unauthorized', reason: 'signed-out' }, { status: 401 }))).toBe('signed-out');
        expect(await classifyAuthResponse('/api/auth/status', Response.json({ error: 'Unauthorized', reason: 'session-expired' }, { status: 401 }))).toBe('session-expired');
        expect(await classifyAuthResponse('/api/auth/status', Response.json({ error: 'Unauthorized' }, { status: 401 }))).toBe('session-expired');
        expect(await classifyAuthResponse('/api/auth/status', new Response('nope', { status: 401 }))).toBe('session-expired');
        expect(await classifyAuthResponse('/api/site/x/live', Response.json({ reason: 'signed-out' }, { status: 401 }))).toBe('session-expired');
    });

    it('reports signed-out when the status probe says so', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockResolvedValueOnce(Response.json({ error: 'Unauthorized', reason: 'signed-out' }, { status: 401 }));
        const win = { location: { origin: 'https://app.test', pathname: '/site/x/live' }, fetch } as unknown as Window;
        installAuthFetchInterceptor(win);
        await win.fetch('/api/site/x/live');
        await vi.waitFor(() => expect(getAuthRequired()).toBe('signed-out'));
    });

    it('remembers a healthy status for 60 seconds per installation', async () => {
        vi.useFakeTimers();
        try {
            const fetch = vi.fn(async (input: RequestInfo | URL) => String(input) === '/api/auth/status'
                ? new Response(null, { status: 204 })
                : Response.json({ code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409 }));
            const win = { location: { origin: 'https://app.test', pathname: '/site/x/live' }, fetch } as unknown as Window;
            installAuthFetchInterceptor(win);
            const statusCalls = () => fetch.mock.calls.filter(call => String(call[0]) === '/api/auth/status').length;
            await win.fetch('/api/site/x/live');
            await vi.waitFor(() => expect(statusCalls()).toBe(1));
            await win.fetch('/api/site/x/live');
            await vi.advanceTimersByTimeAsync(30_000);
            await win.fetch('/api/site/x/live');
            await vi.advanceTimersByTimeAsync(0);
            expect(statusCalls()).toBe(1);
            await vi.advanceTimersByTimeAsync(31_000);
            await win.fetch('/api/site/x/live');
            await vi.waitFor(() => expect(statusCalls()).toBe(2));
        } finally {
            vi.useRealTimers();
        }
    });

    it('uninstall restores the original fetch identity and invalidates pending work', async () => {
        let resolveProbe: ((response: Response) => void) | undefined;
        const probe = new Promise<Response>(resolve => { resolveProbe = resolve; });
        const originalFetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockReturnValueOnce(probe);
        const win = { location: { origin: 'https://app.test', pathname: '/site/a/live' }, fetch: originalFetch } as unknown as Window;
        const uninstall = installAuthFetchInterceptor(win);
        await win.fetch('/api/site/a/live');
        await vi.waitFor(() => expect(originalFetch).toHaveBeenCalledTimes(2));
        uninstall();
        expect(win.fetch).toBe(originalFetch);
        resolveProbe?.(new Response(null, { status: 401 }));
        await Promise.resolve();
        await Promise.resolve();
        expect(getAuthRequired()).toBeNull();
    });

    it('lets a later route report its own auth failure after an earlier route latch', () => {
        window.history.replaceState({}, '', '/site/a/live');
        reportAuthRequired('session-expired');
        window.history.replaceState({}, '', '/');
        const fire = vi.fn();
        startVisiblePolling(undefined, fire, 1000, true);
        expect(fire).toHaveBeenCalledTimes(1);
        reportAuthRequired('tesla-reconnect');
        expect(getAuthRequired()).toBe('tesla-reconnect');
    });

    it('publishes a new snapshot when a later route reports the same reason', () => {
        const listener = vi.fn();
        subscribeAuthRequired(listener);
        window.history.replaceState({}, '', '/site/a/live');
        reportAuthRequired('session-expired');
        const first = getAuthRequiredSnapshot();
        window.history.replaceState({}, '', '/site/b/live');
        reportAuthRequired('session-expired');
        expect(getAuthRequiredSnapshot()).not.toBe(first);
        expect(getAuthRequiredSnapshot()?.path).toBe('/site/b/live');
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it('checks auth status directly with the interceptor installed', async () => {
        window.history.replaceState({}, '', '/site/a/live');
        const original = window.fetch;
        const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
        window.fetch = fetch;
        const uninstall = installAuthFetchInterceptor(window);
        await checkAuthAfterFailure();
        expect(getAuthRequired()).toBe('session-expired');
        expect(fetch).toHaveBeenCalledTimes(1);
        uninstall();
        window.fetch = original;
    });

    it('polling skips immediately and on ticks while auth is required or server markup is present', () => {
        vi.useFakeTimers();
        const fire = vi.fn();
        reportAuthRequired('session-expired');
        startVisiblePolling(undefined, fire, 1000, true);
        vi.advanceTimersByTime(3000);
        expect(fire).not.toHaveBeenCalled();
        vi.useRealTimers();
    });

    it('polling skips a server-rendered sign-in-required marker', () => {
        const marker = document.createElement('div');
        marker.setAttribute('data-sign-in-required', '');
        document.body.append(marker);
        const fire = vi.fn();
        startVisiblePolling(undefined, fire, 1000, true);
        expect(fire).not.toHaveBeenCalled();
        marker.remove();
    });
});
