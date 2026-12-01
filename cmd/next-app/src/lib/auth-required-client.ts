import type { ReauthReason } from './reauth-reason';

type AuthListener = () => void;
export interface AuthRequiredSnapshot {
    readonly reason: ReauthReason;
    readonly path: string;
}

let requiredSnapshot: AuthRequiredSnapshot | null = null;
const listeners = new Set<AuthListener>();
const installed = new WeakMap<Window, () => void>();
const statusChecks = new Map<string, Promise<void>>();

export function reportAuthRequired(reason: ReauthReason): void {
    reportForPath(reason, typeof window === 'undefined' ? '/' : window.location.pathname);
}

function reportForPath(reason: ReauthReason, path: string): void {
    if (requiredSnapshot?.path === path) return;
    requiredSnapshot = { reason, path };
    listeners.forEach(listener => listener());
}

export function getAuthRequired(): ReauthReason | null {
    return requiredSnapshot?.reason ?? null;
}

export function getAuthRequiredPath(): string | null {
    return requiredSnapshot?.path ?? null;
}

export function getAuthRequiredSnapshot(): AuthRequiredSnapshot | null {
    return requiredSnapshot;
}

export function isAuthRequiredForCurrentPath(): boolean {
    return requiredSnapshot !== null && requiredSnapshot.path === (typeof window === 'undefined' ? '/' : window.location.pathname);
}

export function subscribeAuthRequired(listener: AuthListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export async function classifyAuthResponse(url: string, response: Response): Promise<ReauthReason | null> {
    let parsed: URL;
    try {
        parsed = new URL(url, typeof window === 'undefined' ? 'http://localhost' : window.location.origin);
    } catch {
        return null;
    }
    const origin = typeof window === 'undefined' ? parsed.origin : window.location.origin;
    const path = parsed.pathname;
    const allowed = path.startsWith('/api/site/') || path === '/api/sites' || path === '/api/auth/status';
    if (!allowed || parsed.origin !== origin) return null;
    if (response.status === 401) return 'session-expired';
    if (response.status !== 403 && response.status !== 409) return null;
    try {
        const body: unknown = await response.clone().json();
        if (typeof body === 'object' && body !== null) {
            if (response.status === 403 && 'error' in body && body.error === 'Unauthorized') return 'session-expired';
            if (response.status === 409 && 'code' in body && body.code === 'TESLA_CONNECTION_REQUIRED') return 'tesla-reconnect';
            if (response.status === 409 && 'error' in body && body.error === 'needs_reauth') return 'tesla-reconnect';
        }
    } catch {
        return null;
    }
    return null;
}

export function installAuthFetchInterceptor(win: Window): () => void {
    const existing = installed.get(win);
    if (existing) return existing;
    const originalFetch = win.fetch.bind(win);
    const wrappedFetch: typeof win.fetch = async (input, init) => {
        const requestURL = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const requestPath = win.location.pathname;
        const response = await originalFetch(input, init);
        if (win.location.pathname === requestPath) {
            const reason = await classifyAuthResponse(requestURL, response);
            if (reason && win.location.pathname === requestPath) {
                if (new URL(requestURL, win.location.origin).pathname === '/api/auth/status') {
                    reportForPath(reason, requestPath);
                } else {
                    await probeAuthStatus(win, originalFetch, requestPath);
                }
            }
        }
        return response;
    };
    win.fetch = wrappedFetch;
    const uninstall = () => {
        if (win.fetch === wrappedFetch) win.fetch = originalFetch;
        installed.delete(win);
    };
    installed.set(win, uninstall);
    return uninstall;
}

export async function checkAuthAfterFailure(): Promise<void> {
    if (typeof window === 'undefined') return;
    await probeAuthStatus(window, window.fetch.bind(window), window.location.pathname);
}

async function probeAuthStatus(win: Window, fetcher: typeof win.fetch, requestPath: string): Promise<void> {
    const inFlight = statusChecks.get(requestPath);
    if (inFlight) return inFlight;
    const check = (async () => {
        try {
            const response = await fetcher('/api/auth/status', { cache: 'no-store' });
            const reason = await classifyAuthResponse('/api/auth/status', response);
            if (win.location.pathname !== requestPath) return;
            if (reason) reportForPath(reason, requestPath);
        } catch {
            // A status probe is best effort; the original request remains usable.
        }
    })().finally(() => { statusChecks.delete(requestPath); });
    statusChecks.set(requestPath, check);
    return check;
}

export function __resetAuthRequiredForTests(): void {
    requiredSnapshot = null;
    statusChecks.clear();
    listeners.clear();
}
