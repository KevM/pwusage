import type { ReauthReason } from './reauth-reason';

type AuthListener = () => void;
export interface AuthRequiredSnapshot {
    readonly reason: ReauthReason;
    readonly path: string;
}

interface FetchInstallation {
    readonly win: Window;
    readonly path: string;
    readonly rawFetch: typeof window.fetch;
    readonly wrappedFetch: typeof window.fetch;
    statusCheck?: Promise<void>;
    healthyUntil?: number;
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

/**
 * Account deletion needs only a session (the page passes `requireTesla: false, requireEmail: false`),
 * so an email or Tesla gate must never replace its form; only a lost session takes it over.
 */
const SESSION_ONLY_PATHS = new Set(['/account-delete']);

function reasonAppliesToPath(reason: ReauthReason, path: string): boolean {
    return !SESSION_ONLY_PATHS.has(path) || reason === 'signed-out' || reason === 'session-expired';
}

function reportForPath(reason: ReauthReason, path: string): void {
    if (!reasonAppliesToPath(reason, path)) return;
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

const HEALTHY_STATUS_TTL_MS = 60_000;

/**
 * Signed-in pages that can show the sign-in takeover. Public pages and pages
 * with their own sign-in flows (/trmnl/*, /oauth/authorize, /no-sites,
 * /continue) are never intercepted: a takeover would unmount them mid-flow.
 */
export function isAuthGatedPath(pathname: string): boolean {
    return pathname === '/'
        || ['/site/', '/products', '/admin', '/account-delete'].some(prefix =>
            pathname === prefix.replace(/\/$/, '') || (prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname.startsWith(`${prefix}/`)));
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
    if (response.status === 401) {
        if (path !== '/api/auth/status') return 'session-expired';
        try {
            const body: unknown = await response.clone().json();
            if (typeof body === 'object' && body !== null && 'reason' in body && body.reason === 'signed-out') return 'signed-out';
        } catch {
            // Unparseable body: fall through to the default.
        }
        return 'session-expired';
    }
    if (response.status !== 403 && response.status !== 409) return null;
    try {
        const body: unknown = await response.clone().json();
        if (typeof body === 'object' && body !== null) {
            if (response.status === 403 && 'error' in body && body.error === 'Unauthorized') return 'session-expired';
            if (response.status === 409 && 'code' in body && body.code === 'EMAIL_CONFIRMATION_REQUIRED') return 'email-unconfirmed';
            if (response.status === 409 && 'code' in body && body.code === 'TESLA_CONNECTION_REQUIRED') {
                return 'reason' in body && body.reason === 'tesla-connect' ? 'tesla-connect' : 'tesla-reconnect';
            }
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
    if (!isAuthGatedPath(path)) return () => undefined;
    const installation: FetchInstallation = {
        win,
        path,
        rawFetch,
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
            // If another wrapper now sits above ours, win.fetch is left alone and our
            // wrapper stays in the chain as an inert pass-through (active is false).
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
    if (installation) await probeAuthStatus(installation);
}

async function probeAuthStatus(installation: FetchInstallation): Promise<void> {
    const { path, win, rawFetch } = installation;
    if (!installation.active || win.location.pathname !== path || requiredSnapshot?.path === path) return;
    if (installation.healthyUntil !== undefined && Date.now() < installation.healthyUntil) return;
    installation.statusCheck ??= (async () => {
        try {
            const response = await rawFetch('/api/auth/status', { cache: 'no-store' });
            const reason = await classifyAuthResponse('/api/auth/status', response);
            if (!installation.active || win.location.pathname !== path) return;
            if (response.status === 204) installation.healthyUntil = Date.now() + HEALTHY_STATUS_TTL_MS;
            if (reason) reportForPath(reason, path);
        } catch {
            // A status probe is best effort; the original request remains usable.
        }
    })().finally(() => { installation.statusCheck = undefined; });
    return installation.statusCheck;
}

export function __resetAuthRequiredForTests(): void {
    activeInstallations.forEach(installation => installation.uninstall());
    clearSnapshot();
    listeners.clear();
}
