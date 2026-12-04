import { cache } from 'react';
import { Temporal } from '@js-temporal/polyfill';
import { getCurrentCycleStart } from '../billing-cycle';
import { getCachedCycleRollup } from '../cycle-rollup-cache';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '../date-utils';
import { dayRecordJson } from '../day-records';
import { todayRefreshEtag, versionsMatchRows } from '../day-records-http-cache';
import { pool } from '../db';
import { createEnergyRepo } from '../energy-repo-factory';
import { readEnergyHistoryDays } from '../history-day-reads';
import { storedLiveReading } from '../live-page-data';
import { buildMobileLivePowerContract } from '../mobile-dashboard-contract';
import { readMobileHistoryRevision } from '../mobile-history-revision';
import { CompactHistoryStore } from '../prototypes/compact-history-store';
import { verifySiteAccess } from '../auth-checks';
import { SiteRepo } from '../site-repo';
import type { PriorCycleBalances } from './derive';
import type { SiteStoreInitialData } from './site-store';

function settledValue<T>(result: PromiseSettledResult<T>, label: string): T | null {
    if (result.status === 'fulfilled') return result.value;
    console.warn(`[site-store] ${label} unavailable for the initial render:`, result.reason);
    return null;
}

/**
 * The SiteStore's server-rendered starting point for an authorized site:
 * site config and current tariffs (Vercel Data Cache), yesterday's and
 * today's day records (one read), today's refresh etag, the completed-days
 * cycle balances (Data Cache, keyed by tariff versions and prior-day
 * revision) and the stored live reading. Never calls Tesla. Callers must run
 * `verifySiteAccess(siteId)` first. Returns null when the site is missing.
 */
export async function loadSiteStoreInitialData(siteId: string, now = new Date()): Promise<SiteStoreInitialData | null> {
    const siteRepo = new SiteRepo();
    const site = await siteRepo.getSite(siteId);
    if (!site) return null;

    const timeZone = site.timezone || 'UTC';
    const todayDate = Temporal.PlainDate.from(formatSiteDate(now, timeZone));
    const todayStr = todayDate.toString();
    const siteMidnight = parseSiteLocalDateToMidnight(todayStr, timeZone);
    const yesterdayMidnight = parseSiteLocalDateToMidnight(todayDate.subtract({ days: 1 }).toString(), timeZone);
    const tomorrowMidnight = parseSiteLocalDateToMidnight(todayDate.add({ days: 1 }).toString(), timeZone);
    const cycleStart = getCurrentCycleStart(site.billing_start_day || 1, now, timeZone);
    const tariffs = site.tariffs ?? [];
    const history = new CompactHistoryStore(pool);

    const loadPriorCycle = async (): Promise<PriorCycleBalances | null> => {
        if (tariffs.length === 0) return null;
        const repo = createEnergyRepo(timeZone);
        const revision = await readMobileHistoryRevision(siteId, cycleStart, now, siteMidnight);
        const versionKey = [
            tariffs.map(t => `${t.id}:${new Date(t.updated).getTime()}`).join(','),
            revision.priorRevision ?? '',
        ].join(':');
        const usage = await getCachedCycleRollup(
            siteId, cycleStart, siteMidnight,
            () => repo.getUsageByTOU(siteId, cycleStart, siteMidnight),
            versionKey,
        );
        return {
            cycleStart: cycleStart.toISOString(),
            throughDay: todayStr,
            usage: usage.map(u => ({ touName: u.touName || 'Standard', gridUsage: u.gridUsage })),
        };
    };

    const [daysResult, versionsResult, liveResult, priorResult] = await Promise.allSettled([
        readEnergyHistoryDays({ siteId, timeZone, from: yesterdayMidnight, end: tomorrowMidnight, changedSince: null, limit: 2, store: history }),
        history.getDayVersions(siteId, siteMidnight, tomorrowMidnight, now),
        siteRepo.getLiveRefreshState(siteId),
        loadPriorCycle(),
    ]);
    const days = settledValue(daysResult, 'day records') ?? [];
    const versions = settledValue(versionsResult, 'today revision');
    const liveState = settledValue(liveResult, 'stored live reading');
    const priorCycle = settledValue(priorResult, 'cycle balances');

    const todayRow = days.find(day => +day.dayStart === +siteMidnight) ?? null;
    const yesterdayRow = days.find(day => +day.dayStart === +yesterdayMidnight) ?? null;
    const settledEmptyStarts = new Set((versions ?? []).filter(v => v.settledEmpty).map(v => +v.dayStart));
    // Same etag `POST /days/today/refresh` issues, so the first client poll can be `unchanged`.
    const todayEtag = todayRow && versions && versions.length === 1 && versionsMatchRows(versions, [todayRow])
        ? todayRefreshEtag({ siteId, timeZone, day: todayStr, versions })
        : null;

    const reading = liveState ? storedLiveReading(liveState, null, now) : null;
    const power = reading?.liveStatus
        ? buildMobileLivePowerContract({ siteID: siteId, live: reading.liveStatus, now })
        : null;

    return {
        site: {
            id: site.id,
            name: site.name,
            timezone: timeZone,
            billingStartDay: site.billing_start_day || 1,
            sankeyRenderer: site.sankey_renderer ?? null,
        },
        tariffs,
        priorCycle,
        today: todayRow ? dayRecordJson(todayRow, timeZone, settledEmptyStarts) : null,
        todayEtag,
        yesterday: yesterdayRow ? dayRecordJson(yesterdayRow, timeZone, new Set()) : null,
        power,
    };
}

/**
 * The layout's read: `loadSiteStoreInitialData` for a site the viewer may
 * see, else null. Access is verified before any cached site data is read.
 * Never rejects, so a failed read only leaves the store unhydrated.
 * Request-memoized via React `cache()` so layout and page share one read.
 */
export const loadAuthorizedSiteStoreData = cache(async (siteId: string): Promise<SiteStoreInitialData | null> => {
    try {
        // Request-memoized: the page's own access check reuses this answer.
        if (!(await verifySiteAccess(siteId))) return null;
        return await loadSiteStoreInitialData(siteId);
    } catch (error) {
        console.warn('[site-store] initial data unavailable:', error);
        return null;
    }
});
