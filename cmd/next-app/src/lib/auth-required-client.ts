import type { ReauthReason } from './reauth-reason';

type AuthListener = () => void;
export interface AuthRequiredSnapshot {
    readonly reason: ReauthReason;
    readonly path: string;
}

interface FetchInstallation {
    readonly win: Window;
    readonly path: string;
    readonly originalFetch: typeof window.fetch;
    readonly rawFetch: typeof window.fetch;
    readonly wrappedFetch: typeof window.fetch;
    readonly statusChecks: Map<string, Promise<void>>;
    active: boolean;
    uninstall: () => void;
}

let requiredSnapshot: AuthRequiredSnapshot | null = null;
const listeners = new Set<AuthListener>();
const installed = new WeakMap<Window, FetchInstallation>();
const activeInstallations = new Set<FetchInstallation>();

export function reportAuthRequired(reason: ReauthReason): void {
    reportForPath(reason, typeof window === 'undefined' ? '/' : window.location.pathname);
}

function reportForPath(reason: ReauthReason, path: string): void {
    if (requiredSnapshot?.path === path) return;
    requiredSnapshot = { reason, path };
    listeners.forEach(listener => listener());
}

function clearSnapshot(path?: string): void {
    if (requiredSnapshot === null || (path !== undefined && requiredSnapshot.path !== path)) return;
    requiredSnapshot = null;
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
    if (existing?.active) return existing.uninstall;

    const originalFetch = win.fetch;
    const rawFetch = originalFetch.bind(win);
    const path = win.location.pathname;
    clearSnapshot();
    const installation: FetchInstallation = {
        win,
        path,
        originalFetch,
        rawFetch,
        statusChecks: new Map(),
        active: true,
        wrappedFetch: async (input, init) => {
            const requestURL = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            const response = await rawFetch(input, init);
            if (installation.active && win.location.pathname === path) {
                void classifyAuthResponse(requestURL, response).then(reason => {
                    if (!reason || !installation.active || win.location.pathname !== path) return;
                    if (new URL(requestURL, win.location.origin).pathname === '/api/auth/status') {
                        reportForPath(reason, path);
                    } else {
                        void probeAuthStatus(installation);
                    }
                }).catch(() => {
                    // Classification is best effort; preserve the response for its caller.
                });
            }
            return response;
        },
        uninstall: () => {
            if (!installation.active) return;
            installation.active = false;
            installation.statusChecks.clear();
            if (win.fetch === installation.wrappedFetch) win.fetch = originalFetch;
            if (installed.get(win) === installation) installed.delete(win);
            activeInstallations.delete(installation);
            clearSnapshot(path);
        },
    };
    win.fetch = installation.wrappedFetch;
    installed.set(win, installation);
    activeInstallations.add(installation);
    return installation.uninstall;
}

export async function checkAuthAfterFailure(): Promise<void> {
    if (typeof window === 'undefined') return;
    const installation = installed.get(window);
    if (installation?.active) {
        await probeAuthStatus(installation);
        return;
    }
    const path = window.location.pathname;
    try {
        const response = await window.fetch('/api/auth/status', { cache: 'no-store' });
        const reason = await classifyAuthResponse('/api/auth/status', response);
        if (window.location.pathname === path && reason) reportForPath(reason, path);
    } catch {
        // The explicit status check is best effort.
    }
}

async function probeAuthStatus(installation: FetchInstallation): Promise<void> {
    const { statusChecks, path, win, rawFetch } = installation;
    const inFlight = statusChecks.get(path);
    if (inFlight) return inFlight;
    const check = (async () => {
        try {
            const response = await rawFetch('/api/auth/status', { cache: 'no-store' });
            const reason = await classifyAuthResponse('/api/auth/status', response);
            if (!installation.active || win.location.pathname !== path) return;
            if (reason) reportForPath(reason, path);
        } catch {
            // A status probe is best effort; the original request remains usable.
        }
    })().finally(() => { statusChecks.delete(path); });
    statusChecks.set(path, check);
    return check;
}

export function __resetAuthRequiredForTests(): void {
    activeInstallations.forEach(installation => installation.uninstall());
    clearSnapshot();
    listeners.clear();
}
