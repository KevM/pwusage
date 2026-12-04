import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    verifyAccess: vi.fn(),
    getSite: vi.fn(),
    getLiveRefreshState: vi.fn(),
    readDays: vi.fn(),
    getDayVersions: vi.fn(),
    historyRevision: vi.fn(),
    usageByTOU: vi.fn(),
}));

vi.mock('../auth-checks', () => ({ verifySiteAccess: h.verifyAccess }));
vi.mock('../db', () => ({ pool: {} }));
vi.mock('../site-repo', () => ({
    SiteRepo: class {
        getSite = h.getSite;
        getLiveRefreshState = h.getLiveRefreshState;
    },
}));
vi.mock('../history-day-reads', () => ({ readEnergyHistoryDays: h.readDays }));
vi.mock('../prototypes/compact-history-store', () => ({
    CompactHistoryStore: class { getDayVersions = h.getDayVersions; },
}));
vi.mock('../mobile-history-revision', () => ({ readMobileHistoryRevision: h.historyRevision }));
vi.mock('../energy-repo-factory', () => ({ createEnergyRepo: () => ({ getUsageByTOU: h.usageByTOU }) }));

import { clearCycleRollupCache } from '../cycle-rollup-cache';
import { todayRefreshEtag } from '../day-records-http-cache';
import { loadAuthorizedSiteStoreData, loadSiteStoreInitialData } from './load-site-store-initial';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const tariffs = [{ id: 7, site_id: 's1', name: 'Plan', updated: new Date('2026-01-01'), seasons: [] }];

function historyDay(dayStart: string, fetchedAt: string) {
    return {
        dayStart: new Date(dayStart), status: 'open', fetchedAt: new Date(fetchedAt), expectedSlots: 288,
        samples: [{ timestamp: new Date(dayStart), solarWh: 1, loadWh: 2, gridWh: 3, batteryWh: 0, batterySoc: 50 }],
    };
}

describe('loadSiteStoreInitialData', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        clearCycleRollupCache();
        h.verifyAccess.mockResolvedValue(true);
        h.getSite.mockResolvedValue({ id: 's1', name: 'Home', timezone: 'UTC', billing_start_day: 15, sankey_renderer: 'direct', tariffs });
        h.getLiveRefreshState.mockResolvedValue({
            id: 's1', last_live_refresh_at: +NOW - 60_000,
            live_status_cache: {
                solar_power: 3000, load_power: 700, battery_power: 0, grid_power: -2300, percentage_charged: 91,
                timestamp: new Date(+NOW - 60_000).toISOString(),
            },
        });
        h.readDays.mockResolvedValue([
            historyDay('2026-12-01T00:00:00.000Z', '2026-12-02T00:05:00.000Z'),
            historyDay('2026-12-02T00:00:00.000Z', '2026-12-02T11:55:00.000Z'),
        ]);
        h.getDayVersions.mockResolvedValue([{
            dayStart: new Date('2026-12-02T00:00:00.000Z'), status: 'open', fetchedAt: new Date('2026-12-02T11:55:00.000Z'),
            expectedSlots: 288, revision: 'r', payloadChecksum: 'c', settledEmpty: false,
        }]);
        h.historyRevision.mockResolvedValue({ revision: 'r', priorRevision: 'p', latest: null, hasFutureSamples: false });
        h.usageByTOU.mockResolvedValue([{ touName: 'Peak', gridUsage: -2000 }, { touName: undefined, gridUsage: 500 }]);
    });

    it('checks access before reading any cached site data', async () => {
        h.verifyAccess.mockResolvedValue(false);
        expect(await loadAuthorizedSiteStoreData('s1')).toBeNull();
        expect(h.getSite).not.toHaveBeenCalled();
        expect(h.readDays).not.toHaveBeenCalled();
    });

    it('never rejects: a failed read leaves the store unhydrated', async () => {
        h.getSite.mockRejectedValue(new Error('db down'));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(await loadAuthorizedSiteStoreData('s1')).toBeNull();
    });

    it('returns site config, both day records with the refresh etag, cycle balances and the stored reading', async () => {
        const data = await loadSiteStoreInitialData('s1', NOW);
        expect(data?.site).toEqual({ id: 's1', name: 'Home', timezone: 'UTC', billingStartDay: 15, sankeyRenderer: 'direct' });
        expect(data?.tariffs).toBe(tariffs);
        expect(h.readDays).toHaveBeenCalledWith(expect.objectContaining({
            from: new Date('2026-12-01T00:00:00.000Z'), end: new Date('2026-12-03T00:00:00.000Z'), limit: 2,
        }));
        expect(data?.today?.day).toBe('2026-12-02');
        expect(data?.yesterday?.day).toBe('2026-12-01');
        expect(data?.todayEtag).toBe(todayRefreshEtag({
            siteId: 's1', timeZone: 'UTC', day: '2026-12-02',
            versions: await h.getDayVersions.mock.results[0].value,
        }));
        expect(data?.priorCycle).toEqual({
            cycleStart: '2026-11-15T00:00:00.000Z',
            throughDay: '2026-12-02',
            usage: [{ touName: 'Peak', gridUsage: -2000 }, { touName: 'Standard', gridUsage: 500 }],
        });
        expect(h.usageByTOU).toHaveBeenCalledWith('s1', new Date('2026-11-15T00:00:00.000Z'), new Date('2026-12-02T00:00:00.000Z'));
        expect(data?.power).toMatchObject({ live: { solarPower: 3000 }, stateOfCharge: 91 });
    });

    it('omits the etag when the revision read disagrees with the record, and degrades missing pieces to null', async () => {
        h.getDayVersions.mockResolvedValue([]);
        h.getLiveRefreshState.mockRejectedValue(new Error('timeout'));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const data = await loadSiteStoreInitialData('s1', NOW);
        expect(data?.today).not.toBeNull();
        expect(data?.todayEtag).toBeNull();
        expect(data?.power).toBeNull();
    });
});
