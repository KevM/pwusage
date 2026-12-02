import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryMock, dataCacheStore, taggedKeys, revalidateTagMock, unstableCacheImpl } = vi.hoisted(() => {
    const queryMock = vi.fn();
    const dataCacheStore = new Map<string, string>();
    const taggedKeys = new Map<string, Set<string>>();
    const revalidateTagMock = vi.fn((tag: string) => {
        for (const key of taggedKeys.get(tag) ?? []) {
            dataCacheStore.delete(key);
        }
        taggedKeys.delete(tag);
    });
    const unstableCacheImpl = vi.fn(
        <T>(fn: () => Promise<T>, keyParts: string[], options?: { tags?: string[] }) =>
            async () => {
                const key = JSON.stringify(keyParts);
                for (const tag of options?.tags ?? []) {
                    let set = taggedKeys.get(tag);
                    if (!set) {
                        set = new Set();
                        taggedKeys.set(tag, set);
                    }
                    set.add(key);
                }
                const hit = dataCacheStore.get(key);
                if (hit !== undefined) {
                    return JSON.parse(hit) as T;
                }
                const fresh = await fn();
                dataCacheStore.set(key, JSON.stringify(fresh));
                return fresh;
            },
    );
    return { queryMock, dataCacheStore, taggedKeys, revalidateTagMock, unstableCacheImpl };
});

vi.mock('next/cache', () => ({
    unstable_cache: unstableCacheImpl,
    revalidateTag: revalidateTagMock,
}));

vi.mock('./db', () => ({
    pool: { query: queryMock },
}));

import { SiteRepo } from './site-repo';

function makeSiteRow() {
    return {
        id: 'site-1',
        user_id: 'user-1',
        name: 'Home',
        utility: 'PG&E',
        updated: new Date('2026-01-01T00:00:00Z'),
        installed: new Date('2025-01-01T00:00:00Z'),
        timezone: 'America/Chicago',
        billing_start_day: 1,
        billing_start_day_confirmed_at: new Date('2026-02-01T00:00:00Z'),
        timezone_display_mode: 'SITE',
        sankey_renderer: 'classic',
        access_token: 'secret-access',
        refresh_token: 'secret-refresh',
        auth_status: 'active',
        json: { site_name: 'Home' },
    };
}

function makeTariffRow() {
    return {
        tariff_id: 1,
        tariff_name: 'E-TOU-C',
        tariff_updated: new Date('2026-03-01T00:00:00Z'),
        tariff_site_id: 'site-1',
        season_id: null,
        season_name: null,
        from_month: null,
        from_day: null,
        to_month: null,
        to_day: null,
        season_buy_rate: null,
        season_sell_rate: null,
        schedule_id: null,
        schedule_name: null,
        schedule_buy_rate: null,
        schedule_sell_rate: null,
        from_day_of_week: null,
        from_hour: null,
        from_minute: null,
        to_day_of_week: null,
        to_hour: null,
        to_minute: null,
    };
}

function mockSiteLoad() {
    queryMock.mockResolvedValueOnce({ rows: [makeSiteRow()] });
    queryMock.mockResolvedValueOnce({ rows: [makeTariffRow()] });
}

describe('SiteRepo Vercel Data Cache backing', () => {
    beforeEach(() => {
        queryMock.mockReset();
        dataCacheStore.clear();
        taggedKeys.clear();
        revalidateTagMock.mockClear();
        unstableCacheImpl.mockClear();
        new SiteRepo().invalidateCache('site-1');
        revalidateTagMock.mockClear();
    });

    it('serves cold-instance getSite from unstable_cache and rehydrates Date fields', async () => {
        mockSiteLoad();
        const repo = new SiteRepo();
        const first = await repo.getSite('site-1');
        expect(first?.name).toBe('Home');
        expect(queryMock).toHaveBeenCalledTimes(2);
        expect(unstableCacheImpl).toHaveBeenCalledWith(
            expect.any(Function),
            ['site-config', 'site-1'],
            expect.objectContaining({ tags: ['site-config:site-1'] }),
        );

        // Clear only L1 (without firing revalidateTag) to simulate a cold serverless instance.
        queryMock.mockReset();
        await repo.updateLiveStatusCache('site-1', { solar_power: 100 }, Date.now());
        expect(revalidateTagMock).not.toHaveBeenCalled();

        queryMock.mockReset();
        const second = await repo.getSite('site-1');
        expect(queryMock).not.toHaveBeenCalled();
        expect(second?.updated).toBeInstanceOf(Date);
        expect(second?.installed).toBeInstanceOf(Date);
        expect(second?.billing_start_day_confirmed_at).toBeInstanceOf(Date);
        expect(second?.tariffs[0].updated).toBeInstanceOf(Date);
    });

    it('never caches tokens or json in unstable_cache', async () => {
        mockSiteLoad();
        await new SiteRepo().getSite('site-1', { includeTokens: true });
        expect(unstableCacheImpl).not.toHaveBeenCalled();

        mockSiteLoad();
        await new SiteRepo().getSite('site-1', { includeJson: true });
        expect(unstableCacheImpl).not.toHaveBeenCalled();
    });

    it('invalidates site-config tag on site metadata mutations and keeps live-status updates off it', async () => {
        mockSiteLoad();
        const repo = new SiteRepo();
        await repo.getSite('site-1');
        expect(dataCacheStore.size).toBe(1);

        queryMock.mockResolvedValue({ rowCount: 1, rows: [{ timezone: 'America/Chicago' }] });

        await repo.claimLiveRefresh('site-1', 10_000, 5_000);
        await repo.releaseLiveRefreshClaim('site-1', 10_000, null);
        await repo.updateLiveStatusCache('site-1', {}, 10_000);
        expect(revalidateTagMock).not.toHaveBeenCalled();
        expect(dataCacheStore.size).toBe(1);

        await repo.updateSiteBillingDay('site-1', 15);
        expect(revalidateTagMock).toHaveBeenLastCalledWith('site-config:site-1', { expire: 0 });
        expect(dataCacheStore.size).toBe(0);

        mockSiteLoad();
        await repo.getSite('site-1');
        await repo.updateSiteTimezoneDisplayMode('site-1', 'BROWSER');
        expect(revalidateTagMock).toHaveBeenLastCalledWith('site-config:site-1', { expire: 0 });

        await repo.updateSiteSankeyRenderer('site-1', 'modern');
        expect(revalidateTagMock).toHaveBeenLastCalledWith('site-config:site-1', { expire: 0 });

        await repo.upsertSite({ id: 'site-1', name: 'Updated' });
        expect(revalidateTagMock).toHaveBeenLastCalledWith('site-config:site-1', { expire: 0 });
    });

    it('reloads effective tariff after site-local midnight in both L1 and Data Cache', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            // 2026-10-27 23:55 America/Chicago (2026-10-28 04:55Z)
            vi.setSystemTime(new Date('2026-10-28T04:55:00.000Z'));
            mockSiteLoad();
            const repo = new SiteRepo();
            const beforeMidnight = await repo.getSite('site-1');
            expect(beforeMidnight?.tariffs[0].name).toBe('E-TOU-C');
            expect(queryMock).toHaveBeenCalledTimes(2);

            // Advance 10 minutes across America/Chicago midnight (2026-10-28 00:05 local = 05:05Z).
            // Within the 15-minute L1 TTL, both L1 and Data Cache must detect the local date rollover.
            vi.setSystemTime(new Date('2026-10-28T05:05:00.000Z'));
            queryMock.mockResolvedValueOnce({ rows: [makeSiteRow()] });
            queryMock.mockResolvedValueOnce({ rows: [{ ...makeTariffRow(), tariff_id: 2, tariff_name: 'Winter-TOU' }] });

            const afterMidnight = await repo.getSite('site-1');
            expect(afterMidnight?.tariffs[0].name).toBe('Winter-TOU');
            expect(queryMock).toHaveBeenCalledTimes(4);

            // Simulate a cold instance on the same new day: served from the date-keyed Data Cache entry.
            queryMock.mockReset();
            await repo.updateLiveStatusCache('site-1', { solar_power: 0 }, Date.now());
            queryMock.mockReset();
            const coldAfterMidnight = await repo.getSite('site-1');
            expect(coldAfterMidnight?.tariffs[0].name).toBe('Winter-TOU');
            expect(queryMock).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
});
