import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { IncompleteTariffAttributionError } from '@/lib/billing-availability';
import type { Tariff } from '@/lib/db';
import type { MobileLoadTimingWithTimeline } from '@/lib/mobile-bill-summary';
import type { MobileBillSummary } from '@/lib/mobile-dashboard-contract';

const mocks = vi.hoisted(() => ({
    query: vi.fn(), config: vi.fn(), site: vi.fn(), latest: vi.fn(), usage: vi.fn(), history: vi.fn(),
    refresh: vi.fn(), user: vi.fn(), siteIds: vi.fn(), log: vi.fn(), setLogContext: vi.fn(), rateLimit: vi.fn(), tariffs: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSite = mocks.site;
        getSiteCurrencyCode = async () => 'USD';
        invalidateCache = vi.fn();
    },
}));
vi.mock('@/lib/energy-repo-factory', () => ({
    createEnergyRepo: () => ({ getLatestTimestamp: mocks.latest, getUsageByTOU: mocks.usage }),
}));
vi.mock('@/lib/mobile-history-revision', () => ({ readMobileHistoryRevision: mocks.history }));
vi.mock('@/lib/tariff-reattribution', () => ({ getSiteReattributionStatus: async () => null }));
vi.mock('@/lib/today-refresh', () => ({ refreshTodayData: mocks.refresh }));
vi.mock('@/lib/grant-rate-limit', async (importOriginal) => {
    const { grantRateLimitRejection: actualRejection } = await importOriginal<typeof import('@/lib/grant-rate-limit')>();
    return {
    checkGrantRateLimit: mocks.rateLimit,
    grantRateLimitResponseHeaders: ({ retryAfterSeconds }: { retryAfterSeconds: number }) => ({ 'Retry-After': String(retryAfterSeconds) }),
    grantRateLimitRejection: actualRejection,
    };
});
vi.mock('@/lib/auth-checks', () => ({
    verifySiteAccess: async () => true, getAuthorizedSiteIds: mocks.siteIds, getCurrentUser: mocks.user,
}));
vi.mock('@/lib/observability', () => ({
    logEvent: mocks.log, setLogContext: mocks.setLogContext,
    observeRoute: (_route: string, handle: (request: Request) => Promise<Response>) => handle,
}));

import { GET } from './route';
import { GET as getMobileBill } from '@/app/api/site/[id]/bill-summary/route';

const token = 'pwu_int_' + 'a'.repeat(43);
const id = '87ed8088-70f1-482c-86ce-c4ef67106e8d';
const now = new Date('2026-09-19T12:30:00Z');
const current = new Date('2026-09-19T12:25:00Z');
const stale = new Date('2026-09-19T11:25:00Z');
const url = 'https://example.test/api/integrations/v1/billing?siteId=another-home';
/** What the token lookup sees: the grant's scopes and the homes it can still read. */
const auth = { scopes: ['billing:read'], siteIds: ['home'] };

function poll(etag?: string, authorization = `Bearer ${token}`) {
    const headers = new Headers({ Authorization: authorization });
    if (etag) headers.set('If-None-Match', etag);
    return GET(new Request(url, { headers }));
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.setSystemTime(now);
    const config = { name: 'Home', timezone: 'UTC', billing_start_day: 1, currency: 'USD', tariff_ids: [] };
    mocks.site.mockResolvedValue({ ...config, id: 'home', tariffs: [] });
    mocks.config.mockResolvedValue({ rows: [config] });
    mocks.latest.mockResolvedValue(current);
    mocks.history.mockResolvedValue({ latest: current, revision: 'stored-samples', hasFutureSamples: false });
    mocks.usage.mockResolvedValue([
        { cost: -0.1, gridUsage: -2000, tariff: { name: 'Utility' }, touName: 'Peak' },
    ]);
    mocks.user.mockResolvedValue({ id: 'owner' });
    mocks.siteIds.mockResolvedValue(['home']);
    mocks.refresh.mockResolvedValue({ status: 'no-new-rows' });
    mocks.rateLimit.mockResolvedValue({ allowed: true });
    mocks.tariffs.mockResolvedValue({ rows: [] });
    auth.scopes = ['billing:read'];
    auth.siteIds = ['home'];
    mocks.query.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('FROM "OAuthToken" t')) {
            return { rows: [{ grant_id: id, user_id: 'owner', client_id: 'pwu_integration', client_name: 'Script', scopes: auth.scopes }] };
        }
        if (sql.includes('FROM "OAuthGrantSite"')) return { rows: auth.siteIds.map(site_id => ({ site_id })) };
        if (sql.includes('UPDATE "OAuthGrant"')) return { rows: [] };
        if (/FROM "(TariffEffectivePeriod|Tariff|TariffSeason)" WHERE|FROM "TariffSchedule"/.test(sql)) return mocks.tariffs(sql, params);
        return mocks.config(sql);
    });
});

afterEach(() => vi.useRealTimers());

describe('billing integration', () => {
    it('returns the same bill fields and current period banks without the app’s forward schedule', async () => {
        const tariff: Tariff = {
            id: 1, site_id: 'home', name: 'Utility', updated: now,
            seasons: [{
                id: 2, tariff_id: 1, name: 'All year', from_month: 1, from_day: 1, to_month: 12, to_day: 31,
                buy_rate: 0.3, sell_rate: 0.05,
                schedules: [
                    { id: 3, season_id: 2, name: 'Peak', buy_rate: 0.3, sell_rate: 0.05,
                        from_day_of_week: 0, to_day_of_week: 6, from_hour: 6, from_minute: 0, to_hour: 20, to_minute: 0 },
                    { id: 4, season_id: 2, name: 'Off peak', buy_rate: 0.15, sell_rate: 0.04,
                        from_day_of_week: 0, to_day_of_week: 6, from_hour: 20, from_minute: 0, to_hour: 6, to_minute: 0 },
                ],
            }],
        };
        const config = { name: 'Home', timezone: 'UTC', billing_start_day: 1, currency: 'USD', tariff_ids: [tariff.id] };
        mocks.site.mockResolvedValue({ ...config, id: 'home', tariffs: [tariff] });
        mocks.config.mockResolvedValue({ rows: [config] });
        mocks.usage.mockResolvedValue([
            { cost: -0.1, gridUsage: -2000, tariff, touName: 'Peak', buyRate: 0.3, sellRate: 0.05 },
        ]);

        const integrated = await poll();
        const mobile = await getMobileBill(new Request('https://example.test/api/site/home/bill-summary'), {
            params: Promise.resolve({ id: 'home' }),
        });
        expect(integrated.status).toBe(200);
        const appBill = await mobile.json() as MobileBillSummary & { loadTiming: MobileLoadTimingWithTimeline };
        const { tariffTimeline, ...periodBalances } = appBill.loadTiming;
        expect(tariffTimeline.length).toBeGreaterThan(1);
        expect(periodBalances.periods).toEqual([
            expect.objectContaining({ name: 'Peak', isActive: true, cycleNetExportKwh: 2, buyRate: 0.3, sellRate: 0.05 }),
        ]);
        expect(await integrated.json()).toEqual({ ...appBill, loadTiming: periodBalances });
        expect(mocks.site).toHaveBeenCalledWith('home');
        expect(mocks.site).not.toHaveBeenCalledWith('another-home');
        expect(mocks.refresh).not.toHaveBeenCalled();
        const matchingDigest = createHash('sha256').update(token).digest();
        expect(mocks.query.mock.calls[0][1]).toEqual([matchingDigest, 'urn:pwusage:integrations:v1', 'integration', 'token']);
    });

    it('ends timing advice at an upcoming plan change and revalidates when that plan moves', async () => {
        const schedule = (id: number, seasonId: number, name: string, buy: number, sell: number, from: number, to: number) => ({
            id, season_id: seasonId, name, buy_rate: buy, sell_rate: sell,
            from_day_of_week: 0, to_day_of_week: 6, from_hour: from, from_minute: 0, to_hour: to, to_minute: 0,
        });
        const season = (id: number, tariffId: number, schedules: ReturnType<typeof schedule>[]) => ({
            id, tariff_id: tariffId, name: 'All year', from_month: 1, from_day: 1, to_month: 12, to_day: 31,
            buy_rate: 0.3, sell_rate: 0.04, schedules,
        });
        const active: Tariff = { id: 1, site_id: 'home', name: 'Utility', updated: now, seasons: [season(2, 1, [
            schedule(3, 2, 'Peak', 0.3, 0.04, 6, 24),
            schedule(4, 2, 'Off peak', 0.1, 0.03, 0, 6),
        ])] };
        // The next plan reuses "Off peak" but imports at 50¢ all day.
        const next: Tariff = { id: 11, site_id: 'home', name: 'New utility plan', updated: now, seasons: [season(12, 11, [
            schedule(13, 12, 'Off peak', 0.5, 0.03, 0, 24),
        ])] };
        let changeDate = '2026-09-20';
        const config = { name: 'Home', timezone: 'UTC', billing_start_day: 1, currency: 'USD', tariff_ids: [active.id] };
        mocks.site.mockResolvedValue({ ...config, id: 'home', tariffs: [active] });
        mocks.config.mockResolvedValue({ rows: [config] });
        mocks.tariffs.mockImplementation(async (sql: string, params?: [number[]]) => {
            if (sql.includes('FROM "TariffEffectivePeriod" WHERE')) {
                return { rows: [
                    { id: 1, tariff_id: active.id, effective_from: '2026-01-01', effective_to: changeDate },
                    { id: 2, tariff_id: next.id, effective_from: changeDate, effective_to: null },
                ] };
            }
            if (sql.includes('FROM "Tariff" WHERE id = ANY')) return { rows: [next].filter(plan => params?.[0].includes(plan.id)) };
            if (sql.includes('FROM "TariffSeason"')) return { rows: params?.[0].includes(next.id) ? next.seasons : [] };
            if (sql.includes('FROM "TariffSchedule"')) {
                return { rows: next.seasons!.flatMap(s => params?.[0].includes(s.id) ? s.schedules! : []) };
            }
            throw new Error(`Unexpected tariff query: ${sql}`);
        });
        mocks.usage.mockResolvedValue([
            { cost: 0.6, gridUsage: 2000, tariff: active, touName: 'Peak', buyRate: 0.3, sellRate: 0.04 },
            { cost: -0.06, gridUsage: -2000, tariff: active, touName: 'Off peak', buyRate: 0.1, sellRate: 0.03 },
        ]);

        const first = await poll();
        expect(first.status).toBe(200);
        const body = await first.json() as MobileBillSummary;
        expect(body.loadTiming?.nextCheaper).toBeNull();
        const etag = first.headers.get('ETag')!;
        expect((await poll(etag)).status).toBe(304);
        changeDate = '2026-09-21';
        const moved = await poll(etag);
        expect(moved.status).toBe(200);
        expect((await moved.json() as MobileBillSummary).loadTiming?.nextCheaper).toEqual(
            expect.objectContaining({ name: 'Off peak', marginalCost: 0.03 }),
        );
    });

    it('returns an empty 304 for a matching ETag without recalculating the bill', async () => {
        const initial = await poll();
        const etag = initial.headers.get('ETag');
        expect(etag).toMatch(/^W\/"bill-v1-compact-/);
        const repeated = await poll(`"an-old-tag", ${etag?.slice(2)}`);
        expect(repeated.status).toBe(304);
        expect(await repeated.text()).toBe('');
        expect(repeated.headers.get('ETag')).toBe(etag);
        expect(repeated.headers.get('Vary')).toBe('Authorization');
        expect(mocks.usage).toHaveBeenCalledTimes(1);
        expect((await poll(etag?.replace('bill-v1-compact-', 'bill-v1-'))).status).toBe(200);
    });

    it('refreshes a stale bill before comparing the ETag and returns any new sample', async () => {
        mocks.latest.mockResolvedValue(stale);
        mocks.history.mockResolvedValue({ latest: stale, revision: 'old-samples', hasFutureSamples: false });
        const initial = await poll();
        const etag = initial.headers.get('ETag') ?? undefined;
        expect((await initial.json()).sources.energyDataThrough).toBe(stale.toISOString());

        mocks.refresh.mockImplementation(async () => {
            mocks.latest.mockResolvedValue(current);
            mocks.history.mockResolvedValue({ latest: current, revision: 'new-samples', hasFutureSamples: false });
            return { status: 'persisted' };
        });
        const refreshed = await poll(etag);
        expect(refreshed.status).toBe(200);
        expect(refreshed.headers.get('ETag')).not.toBe(etag);
        expect((await refreshed.json()).sources.energyDataThrough).toBe(current.toISOString());
        expect(mocks.refresh).toHaveBeenCalledTimes(2);
        expect(mocks.log).toHaveBeenCalledWith('info', 'integration.billing.refresh', {
            status: 'persisted', ageMs: 65 * 60_000,
        });
    });

    it('refreshes when data is missing and allows reuse when data stays unavailable', async () => {
        mocks.latest.mockResolvedValue(null);
        mocks.history.mockResolvedValue({ latest: null, revision: 'empty', hasFutureSamples: false });
        mocks.usage.mockRejectedValue(new IncompleteTariffAttributionError());

        const initial = await poll();
        expect(await initial.json()).toMatchObject({
            currentBill: { status: 'incomplete-attribution', periods: [] },
            sources: { energyDataThrough: null },
        });
        vi.setSystemTime(new Date(+now + 1000));
        const unmatchedRefresh = await poll(initial.headers.get('ETag') ?? undefined);
        expect(unmatchedRefresh.status).toBe(304);
        expect(mocks.refresh).toHaveBeenCalledTimes(2);
    });

    it('returns 403 when the grant lacks billing:read', async () => {
        auth.scopes = ['usage:read'];
        expect((await poll('*')).status).toBe(403);
        expect(mocks.latest).not.toHaveBeenCalled();
        expect(mocks.refresh).not.toHaveBeenCalled();
    });

    it('returns 401 for an MCP access token', async () => {
        expect((await poll(undefined, 'Bearer pwu_oat_' + 'a'.repeat(43))).status).toBe(401);
        expect(mocks.query).not.toHaveBeenCalled();
    });

    it('returns 401 when the token’s home is no longer authorized', async () => {
        auth.siteIds = [];
        const response = await poll();
        expect(response.status).toBe(401);
        expect(mocks.site).not.toHaveBeenCalled();
    });

    it('returns 401 when a token somehow reaches more than one home', async () => {
        auth.siteIds = ['home', 'second-home'];
        expect((await poll()).status).toBe(401);
        expect(mocks.site).not.toHaveBeenCalled();
    });

    it('logs grantId, not integrationId', async () => {
        await poll();
        expect(mocks.setLogContext).toHaveBeenCalledWith({ siteId: 'home', grantId: id });
    });

    it('authenticates before revalidating or refreshing', async () => {
        expect((await poll('*', 'invalid')).status).toBe(401);
        expect(mocks.query).not.toHaveBeenCalled();
        mocks.query.mockResolvedValueOnce({ rows: [] });
        const revoked = await poll('*');
        expect(revoked.status).toBe(401);
        expect(revoked.headers.get('www-authenticate')).toBe('Bearer');
        expect(mocks.latest).not.toHaveBeenCalled();
        expect(mocks.refresh).not.toHaveBeenCalled();
    });

    it('returns 429 with Retry-After when the grant is over its rate limit', async () => {
        mocks.rateLimit.mockResolvedValueOnce({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 30 });
        const response = await poll();
        expect(response.status).toBe(429);
        expect(response.headers.get('retry-after')).toBe('30');
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(await response.json()).toEqual({ error: 'rate_limited' });
        expect(mocks.site).not.toHaveBeenCalled();
        expect(mocks.refresh).not.toHaveBeenCalled();
    });

    it('returns 503 with Retry-After when the limiter cannot reach the database', async () => {
        mocks.rateLimit.mockResolvedValueOnce({ allowed: false, reason: 'unavailable', retryAfterSeconds: 5 });
        const response = await poll();
        expect(response.status).toBe(503);
        expect(response.headers.get('retry-after')).toBe('5');
        expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
        expect(mocks.site).not.toHaveBeenCalled();
    });

    it('counts each authenticated request against its grant', async () => {
        expect((await poll()).status).toBe(200);
        expect(mocks.rateLimit).toHaveBeenCalledWith(id);
    });

    it('does not count requests with an invalid token', async () => {
        expect((await poll(undefined, 'invalid')).status).toBe(401);
        expect(mocks.rateLimit).not.toHaveBeenCalled();
    });
});
