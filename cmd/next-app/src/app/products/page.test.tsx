import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

// Real auth-checks and SiteRepo against a fake pool; the Tesla client is faked.
const h = vi.hoisted(() => ({
    queries: [] as string[],
    token: null as Record<string, unknown> | null,
    authState: { is_active: true, session_version: 0, roles: ['user'], created_at_seconds: null } as Record<string, unknown> | null,
    teslaState: { is_active: true, auth_status: 'active', tesla_refresh_state: 'ok', refresh_lock_expires: null, tesla_refresh_retry_after: null, has_refresh_token: true } as Record<string, unknown>,
    siteRows: [] as { id: string; name: string }[],
    memos: [] as Map<string, unknown>[],
    getProducts: vi.fn(),
    createClient: vi.fn(),
    redirect: vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); }),
}));

vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    cache: <A extends unknown[], R>(fn: (...args: A) => R) => {
        const memo = new Map<string, R>();
        h.memos.push(memo as Map<string, unknown>);
        return (...args: A) => {
            const key = JSON.stringify(args);
            if (!memo.has(key)) memo.set(key, fn(...args));
            return memo.get(key)!;
        };
    },
}));
vi.mock('@/lib/db', async importOriginal => {
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
        h.queries.push(sql);
        if (sql.includes('has_refresh_token')) return { rows: [h.teslaState] };
        if (sql.includes('FROM "User"')) return { rows: h.authState ? [h.authState] : [] };
        if (sql.includes('SELECT id, name FROM "Site"')) {
            const ids = /ANY/.test(sql) ? (params as [string[]])[0] : null;
            return { rows: ids ? h.siteRows.filter(r => ids.includes(r.id)) : h.siteRows };
        }
        throw new Error(`unexpected query: ${sql}`);
    });
    return { ...await importOriginal<typeof import('@/lib/db')>(), pool: { query }, getDb: () => ({ query }) };
});
vi.mock('next/headers', () => ({
    cookies: async () => ({ get: (name: string) => name === 'site_auth' ? { value: 'jwt' } : undefined }),
}));
vi.mock('next/navigation', () => ({ redirect: h.redirect }));
vi.mock('@/lib/auth-jwt', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/auth-jwt')>(),
    verifySiteToken: () => h.token,
}));
vi.mock('@/lib/tesla-client-factory', () => ({ createTeslaClientForUser: h.createClient }));

import { SignInRequired } from '@/components/auth/SignInRequired';
import { SiteRepo } from '@/lib/site-repo';
import ProductsPage from './page';

/** Site config + current tariffs come from the Vercel Data Cache (`getSite`), not the narrow summary query. */
const getSiteSpy = vi.spyOn(SiteRepo.prototype, 'getSite');

const props = () => ({ searchParams: Promise.resolve({}) });

/** The products handed to DashboardCards, or [] when the empty state renders. */
function cards(page: ReactElement): { id: string; site_name: string; type?: string }[] {
    let found: { id: string; site_name: string }[] = [];
    const walk = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(walk);
        const el = node as { props?: { initialProducts?: typeof found; children?: unknown } };
        if (el.props?.initialProducts) found = el.props.initialProducts;
        walk(el.props?.children);
    };
    walk(page);
    return found;
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('ProductsPage', () => {
    beforeEach(() => {
        h.queries.length = 0;
        h.memos.forEach(m => m.clear());
        h.token = { sub: 'user-1', sites: [], roles: ['user'], sv: 0 };
        h.teslaState = { is_active: true, auth_status: 'active', tesla_refresh_state: 'ok', refresh_lock_expires: null, tesla_refresh_retry_after: null, has_refresh_token: true };
        h.authState = { is_active: true, session_version: 0, roles: ['user'], created_at_seconds: null };
        h.siteRows = [];
        h.getProducts.mockReset().mockResolvedValue([]);
        h.createClient.mockReset().mockResolvedValue({ getProducts: h.getProducts });
        h.redirect.mockClear();
        getSiteSpy.mockReset().mockResolvedValue(undefined);
    });

    it('lists energy sites, then vehicles, from one auth and one narrow site query', async () => {
        h.siteRows = [{ id: 's1', name: 'Home' }, { id: 's2', name: 'Cabin' }];
        h.getProducts.mockResolvedValue([{ id: 'v', vehicle_id: 7, display_name: 'Model Y', vin: 'VIN1' }]);

        const page = await ProductsPage(props());

        expect(cards(page).map(c => [c.id, c.site_name])).toEqual([
            ['s1', 'Home'], ['s2', 'Cabin'], ['vehicle-7', 'Model Y'],
        ]);
        // resolveAuth loads the site summaries; the Tesla state read follows.
        // Tariffs come from the cached site config, one read per authorized site.
        expect(h.queries).toHaveLength(3);
        expect(getSiteSpy.mock.calls.map(([id]) => id)).toEqual(['s1', 's2']);
        expect(h.queries[1]).toMatch(/SELECT id, name FROM "Site"/);
        expect(h.queries[2]).toContain('has_refresh_token');
        expect(h.queries.some(q => q.includes('Tariff'))).toBe(false);
    });

    it('finishes the site read while the vehicle lookup is still waiting on Tesla', async () => {
        h.siteRows = [{ id: 's1', name: 'Home' }];
        let releaseVehicles!: (value: unknown[]) => void;
        h.getProducts.mockReturnValue(new Promise(resolve => { releaseVehicles = resolve; }));

        let done = false;
        const pending = ProductsPage(props()).then(page => { done = true; return page; });
        await tick();

        expect(h.getProducts).toHaveBeenCalled();
        expect(h.queries.filter(q => q.includes('"Site"'))).toHaveLength(1);
        expect(done).toBe(false);

        releaseVehicles([{ id: 'v', vehicle_id: 7, display_name: 'Model Y' }]);
        expect(cards(await pending).map(c => c.id)).toEqual(['s1', 'vehicle-7']);
    });

    it('derives each card\'s rate period from the cached site tariffs, and survives a failed config read', async () => {
        h.siteRows = [{ id: 's1', name: 'Home' }, { id: 's2', name: 'Cabin' }];
        const tariffs = [{
            id: 1, site_id: 's1', name: 'EV2-A', updated: new Date('2026-01-01'),
            seasons: [{
                id: 2, tariff_id: 1, name: 'All year', from_month: 1, from_day: 1, to_month: 12, to_day: 31,
                buy_rate: 0.2, sell_rate: 0.05,
                schedules: [{
                    id: 3, season_id: 2, name: 'Standard', buy_rate: 0.2, sell_rate: 0.05,
                    from_day_of_week: 0, to_day_of_week: 6, from_hour: null, from_minute: null, to_hour: null, to_minute: null,
                }],
            }],
        }];
        getSiteSpy.mockImplementation(async (id: string) => {
            if (id === 's2') throw new Error('cache down');
            return { id, name: 'Home', timezone: 'UTC', billing_start_day: 1, tariffs } as unknown as Awaited<ReturnType<SiteRepo['getSite']>>;
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const products = cards(await ProductsPage(props())) as unknown as { id: string; currentTariff: string; tariffs?: unknown; percentage_charged: number | null }[];
        expect(products.map(p => [p.id, p.currentTariff])).toEqual([['s1', 'All year - EV2-A'], ['s2', 'Unknown']]);
        expect(products[0].tariffs).toBe(tariffs);
        expect(products[1].tariffs).toBeUndefined();
        // Charge stays unknown until the first live reading.
        expect(products[0].percentage_charged).toBeNull();
        warn.mockRestore();
    });

    it('keeps the energy cards when the vehicle lookup fails', async () => {
        h.siteRows = [{ id: 's1', name: 'Home' }];
        h.getProducts.mockRejectedValue(new Error('Tesla down'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        expect(cards(await ProductsPage(props())).map(c => c.id)).toEqual(['s1']);
        expect(warn).toHaveBeenCalledWith('[ProductsPage] Failed to load vehicle products:', expect.any(Error));
        warn.mockRestore();
    });

    it('shows vehicles alone for a car-only user', async () => {
        h.getProducts.mockResolvedValue([{ id: 'v', vehicle_id: 7, display_name: 'Model Y' }]);
        expect(cards(await ProductsPage(props())).map(c => c.id)).toEqual(['vehicle-7']);
    });

    it('shows the session-expired screen for a revoked session without reading sites or Tesla', async () => {
        h.authState = { is_active: false, session_version: 0, roles: ['user'], created_at_seconds: null };
        const tree = await ProductsPage(props());
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'session-expired', callbackPath: '/products' } });
        expect(h.redirect).not.toHaveBeenCalled();
        expect(h.queries).toHaveLength(1);
        expect(h.createClient).not.toHaveBeenCalled();
    });

    it('shows the tesla-reconnect screen with the query kept in the callback', async () => {
        h.teslaState = { ...h.teslaState, auth_status: 'revoked' };
        const tree = await ProductsPage({ searchParams: Promise.resolve({ debugNoEnergy: '1' }) });
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'tesla-reconnect', callbackPath: '/products?debugNoEnergy=1' } });
        expect(h.createClient).not.toHaveBeenCalled();
    });

    it('asks a legacy token with no subject to sign in again, without the vehicle lookup', async () => {
        h.token = { sites: ['s2', 'gone', 's1'], roles: ['user'] };
        h.siteRows = [{ id: 's1', name: 'Home' }, { id: 's2', name: 'Cabin' }];

        const tree = await ProductsPage(props());
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'session-expired', callbackPath: '/products' } });
        expect(h.createClient).not.toHaveBeenCalled();
    });
});
