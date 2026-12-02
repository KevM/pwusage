import { createHash } from 'node:crypto';
import { logEvent, observeRoute, setLogContext } from '@/lib/observability';
import type { MobileTodayCost } from '@/lib/mobile-dashboard-contract';
import { NextResponse } from 'next/server';
import { isTeslaAuthError } from '@/lib/tesla-client';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { EnergyRepo } from '@/lib/energy-repo';
import { SiteRepo } from '@/lib/site-repo';
import { Schedule, getCurrentTariffLabel } from '@/lib/schedule';
import { verifySiteAccess } from '@/lib/auth-checks';
import { withRequestContext } from '@/lib/request-context';
import { formatSiteDate } from '@/lib/date-utils';
import { refreshLiveStatus, refreshTodayData, type RefreshTodayResult } from '@/lib/today-refresh';
import { readMobileHistoryRevision, type MobileHistoryRevision } from '@/lib/mobile-history-revision';
import { readCurrentMobileSite, readMobileBillConfiguration } from '@/lib/mobile-bill-revision';
import { getCurrentCycleStart } from '@/lib/billing-cycle';
import { getCachedCycleRollup } from '@/lib/cycle-rollup-cache';
import { todayNetExportByPeriod } from '@/lib/headroom-from-bins';
import { activeLoadTimingForMobile } from '@/lib/mobile-load-timing';
import {
    buildMobileDashboardContract,
    maxBucketSampleTimestamp,
    MOBILE_SOC_MAX_AGE_MS,
    sumBucketedTodayRows,
} from '@/lib/mobile-dashboard-contract';
import { buildSitePowerResponse } from '@/lib/site-power-response';
import {
    latestTodaySample,
    MOBILE_ENERGY_STALE_AFTER_MS,
    MOBILE_FOLLOWED_IMPORT_WINDOW_MS,
    MOBILE_FORCED_IMPORT_TIMEOUT_MS,
    MOBILE_STALE_RETRY_INTERVAL_MS,
    resolveHistoryRefreshStatus,
} from '@/lib/today-refresh-status';

export const dynamic = 'force-dynamic';
// Token refresh, today's import, and an uncached cycle rollup can exceed 10s.
export const maxDuration = 60;

function summaryRevision(
    site: NonNullable<Awaited<ReturnType<SiteRepo['getSite']>>>,
    history: MobileHistoryRevision,
    midnight: Date,
    cycleStart: Date,
    now: Date,
    currency: string | null
) {
    // The tariff period can advance without a new sample. Day and cycle
    // identity also change across midnight and billing boundaries.
    const active = new Schedule(site.tariffs, site.timezone).getTariffPeriod(now);
    return createHash('sha256').update(JSON.stringify([
        'mobile-summary-v1', site.id, site.name, site.timezone, +midnight, +cycleStart,
        history.revision, site.tariffs.map(tariff => tariff.id), active?.schedule.id, currency
    ])).digest('hex');
}

async function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
    return withRequestContext(async () => {
        try {
            const { searchParams } = new URL(request.url);
            const { id: siteId } = await params;

            if (!siteId) {
                return NextResponse.json({ error: 'Missing siteId' }, { status: 400 });
            }

            if (!(await verifySiteAccess(siteId))) {
                return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
            }

            setLogContext({ siteId });
            const view = searchParams.get('view');
            if (view === 'power') return await buildSitePowerResponse(siteId);

            // The web app moved to `/power` and `/days/today/refresh` (SiteStore).
            // Only the views shipped iOS builds and widgets still call remain.
            if (view !== 'mobile') {
                return NextResponse.json(
                    { error: 'Unsupported view. Use /api/site/[id]/power for live power.' },
                    { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
                );
            }

            const siteRepo = new SiteRepo();
            const now = new Date();
            const historyCheck = searchParams.get('historyCheck') === '1';
            const forceRefresh = !historyCheck && searchParams.get('refresh') === '1';
            const { site, config: validConfig } = await readCurrentMobileSite(siteRepo, siteId);
            const siteTimezone = site?.timezone ?? 'UTC';
            const siteMidnight = EnergyRepo.getSiteMidnight(now, siteTimezone);
            const cycleStart = getCurrentCycleStart(site?.billing_start_day || 1, now, siteTimezone);
            const repo = createEnergyRepo(siteTimezone);
            const readRevision = (end: Date) => readMobileHistoryRevision(siteId, cycleStart, end, siteMidnight);
            // Read the lease before history, so a finished import's commit is visible.
            const followedImport = historyCheck ? siteRepo.getImportStatus(siteId) : null;
            const [liveResult, initialHistory] = await Promise.all([
                // A pull forces live-power first, so this cache already holds its reading.
                refreshLiveStatus(siteId, { cacheTtlMs: 60 * 1000 }),
                Promise.resolve(followedImport).then(() => readRevision(now)),
            ]);

            if (liveResult.status === 'connection-required' || liveResult.status === 'no-tokens') {
                return NextResponse.json({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
            }
            if (liveResult.status === 'site-not-found') {
                return NextResponse.json({ error: 'Site not found' }, { status: 404 });
            }
            if (!liveResult.liveStatus) {
                return NextResponse.json({ error: liveResult.errorMessage || 'Failed to fetch live status' }, { status: 500 });
            }

            const liveStatus = liveResult.liveStatus;
            const latestBefore = initialHistory && latestTodaySample(initialHistory.latest, siteMidnight);
            let result: RefreshTodayResult['status'] | undefined;
            let importDurationMs: number | undefined;
            let importError: string | undefined;
            let history = initialHistory;
            let historyIsCurrent = true;
            let historyEnd = now;
            {
                const isStale = !latestBefore || +now - +latestBefore > MOBILE_ENERGY_STALE_AFTER_MS;
                const followed = await followedImport;
                if (followed) {
                    if (followed.isImporting) {
                        result = 'in-flight';
                    } else if (isStale && +now - followed.lastImportAt > MOBILE_FOLLOWED_IMPORT_WINDOW_MS) {
                        result = 'error';
                        importError = 'The followed import released without recording success.';
                    }
                } else if (forceRefresh || isStale) {
                    const startedAt = Date.now();
                    try {
                        const refreshed = await refreshTodayData(siteId, forceRefresh
                            ? {
                                force: true,
                                timeoutMs: MOBILE_FORCED_IMPORT_TIMEOUT_MS,
                                ...(process.env.MOBILE_MANUAL_IMPORT_NO_COOLDOWN === 'true' ? { skipCooldown: true } : {}),
                            }
                            : { minIntervalMs: MOBILE_STALE_RETRY_INTERVAL_MS });
                        result = refreshed.status;
                        importError = refreshed.errorMessage;
                    } catch (error) {
                        result = 'error';
                        importError = error instanceof Error ? error.message : String(error);
                    } finally {
                        importDurationMs = Date.now() - startedAt;
                    }
                    // The import may have committed immediately before returning an
                    // error or while a concurrent caller was acquiring the lease.
                    const completedAt = new Date();
                    if (+EnergyRepo.getSiteMidnight(completedAt, siteTimezone) === +siteMidnight) {
                        historyEnd = completedAt;
                    }
                    try {
                        history = await readRevision(historyEnd);
                    } catch (error) {
                        // The stored history is still usable, but its revision may predate the import.
                        historyIsCurrent = false;
                        console.warn('[site-live] history revision reread failed:', error);
                    }
                }
            }
            const latestAfter = history && latestTodaySample(history.latest, siteMidnight);
            const historyStatus = resolveHistoryRefreshStatus(result, latestAfter, historyEnd, siteMidnight);
            logEvent(result === 'error' ? 'warn' : 'info', 'mobile.history.checked', {
                manual: forceRefresh, followUp: historyCheck, outcome: historyStatus,
                importResult: result ?? 'not-requested', importDurationMs, importError,
                liveStatusAt: liveStatus.timestamp,
                energyBefore: latestBefore?.toISOString() ?? null,
                energyAfter: latestAfter?.toISOString() ?? null,
            });
            const revision = site && history && historyIsCurrent && !history.hasFutureSamples && validConfig
                ? summaryRevision(site, history, siteMidnight, cycleStart, now, validConfig.currency)
                : undefined;
            if (revision && revision === searchParams.get('knownHistoryRevision')) {
                return new NextResponse(null, {
                    status: 304,
                    headers: { 'Cache-Control': 'private, no-store', 'X-PWUsage-History-Refresh': historyStatus },
                });
            }

            const todayDetail = await repo.getRawEnergyData(siteId, siteMidnight, historyEnd);
            // Today's bins only (from site midnight), built from the detail read above.
            const historyRows = await repo.getBucketedEnergyData(siteId, siteMidnight, historyEnd, todayDetail);
            const currentTariff = getCurrentTariffLabel(site, now);
            const todayComplete = true;
            let calculationsComplete = true;

            // Active load timing for the current TOU period: today's
            // contribution comes from `historyRows`; the only added query is
            // the completed-days rollup, cached to the day boundary.
            let activeLoadTiming: ReturnType<typeof activeLoadTimingForMobile> = null;
            try {
                if ((site?.tariffs?.length ?? 0) > 0) {
                    const schedule = new Schedule(site!.tariffs, site!.timezone);
                    const activePeriod = schedule.getTariffPeriod(now);
                    const activeName = activePeriod ? (activePeriod.schedule.name || 'Standard') : null;

                    if (activeName) {
                        const siteMidnight = EnergyRepo.getSiteMidnight(now, site!.timezone);
                        const cycleStart = getCurrentCycleStart(site!.billing_start_day, now, site!.timezone);
                        const tariffVersionKey = [
                            site!.tariffs.map(t => `${t.id}:${new Date(t.updated).getTime()}`).join(','),
                            history?.priorRevision ?? '',
                        ].join(':');

                        const priorCycle = await getCachedCycleRollup(
                            `mobile:${siteId}`, cycleStart, siteMidnight,
                            () => repo.getUsageByTOU(siteId, cycleStart, siteMidnight),
                            tariffVersionKey
                        );

                        const todayByPeriod = todayNetExportByPeriod(historyRows, siteMidnight, schedule);

                        activeLoadTiming = activeLoadTimingForMobile(
                            schedule,
                            now,
                            priorCycle,
                            todayByPeriod,
                            maxBucketSampleTimestamp(historyRows)
                        );
                    }
                }
            } catch (headroomError) {
                calculationsComplete = false;
                // Never fail the live strip over the glyph.
                console.warn('[site-live] load timing unavailable:', headroomError);
            }

            // `now` predates the Tesla fetch above; a reading newer than it is not from the future.
            const readingsCheckedAt = new Date();
            const liveSourceMs = new Date(liveStatus.timestamp).getTime();
            const liveSocUsable = typeof liveStatus.percentage_charged === 'number'
                && Number.isFinite(liveStatus.percentage_charged)
                && liveStatus.percentage_charged >= 0 && liveStatus.percentage_charged <= 100
                && Number.isFinite(liveSourceMs)
                && readingsCheckedAt.getTime() - liveSourceMs >= 0
                && readingsCheckedAt.getTime() - liveSourceMs <= MOBILE_SOC_MAX_AGE_MS;
            // Most responses use the already-fetched live cache. Only a missing
            // value incurs one small, indexed DB read; never fetch Tesla again.
            const fallbackSoc = !liveSocUsable
                ? await repo.getLatestBatterySoc(siteId, new Date(readingsCheckedAt.getTime() - MOBILE_SOC_MAX_AGE_MS))
                : null;
            // Use canonical daily TOU netting, never bucket averages or the current rate.
            // Only the mobile response needs this; it adds no Tesla requests.
            let todayCost: MobileTodayCost | null = null;
            if ((site?.tariffs?.length ?? 0) > 0) {
                try {
                    const [usage, currency] = await Promise.all([
                        repo.getUsageByTOU(siteId, siteMidnight, historyEnd, todayDetail),
                        validConfig ? Promise.resolve(validConfig.currency) : siteRepo.getSiteCurrencyCode(siteId),
                    ]);
                    if (usage.length > 0 && usage.every(item => item.touName !== 'Unknown'
                        && typeof item.cost === 'number' && Number.isFinite(item.cost))) {
                        const importCharges = usage.reduce((sum, item) => sum + Math.max(item.cost!, 0), 0);
                        const exportCredits = usage.reduce((sum, item) => sum + Math.max(-item.cost!, 0), 0);
                        if (Number.isFinite(importCharges) && Number.isFinite(exportCredits)) {
                            todayCost = { netCost: importCharges - exportCredits, importCharges, exportCredits, currency: currency || 'USD' };
                        }
                    }
                } catch (error) {
                    calculationsComplete = false;
                    console.warn('[site-live] daily cost unavailable:', error);
                }
            }
            const mobileContract = buildMobileDashboardContract({
                site: { id: siteId, name: site?.name ?? '', timezone: siteTimezone },
                live: liveStatus,
                fallbackSoc,
                energyTimestamp: maxBucketSampleTimestamp(historyRows),
                now: readingsCheckedAt,
                activeTariff: currentTariff,
                activeLoadTiming,
                today: sumBucketedTodayRows(historyRows, siteMidnight),
                todayComplete,
                todayCost,
                bill: null,
                todayDate: formatSiteDate(now, siteTimezone),
            });

            // A concurrent import or configuration edit during detail reads can
            // make the computed fields a mix of snapshots. Do not tag that result.
            let stableRevision: string | undefined;
            if (revision && history && calculationsComplete) {
                try {
                    const [currentHistory, currentConfig] = await Promise.all([
                        readRevision(historyEnd), readMobileBillConfiguration(siteId),
                    ]);
                    if (currentHistory.revision === history.revision
                        && JSON.stringify(currentConfig) === JSON.stringify(validConfig)) stableRevision = revision;
                } catch (error) {
                    // The summary is still usable; only its later reuse is lost.
                    console.warn('[site-live] revision check failed:', error);
                }
            }
            return NextResponse.json({
                ...mobileContract,
                historyRefresh: { status: historyStatus },
                ...(stableRevision ? { historyRevision: stableRevision } : {}),
            } satisfies typeof mobileContract, { headers: { 'Cache-Control': 'private, no-store' } });
        } catch (error) {
            console.error('[site-live] error:', error);
            if (isTeslaAuthError(error)) {
                return NextResponse.json({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409 });
            }

            return NextResponse.json({ error: 'Failed to fetch site live data' }, { status: 500 });
        }
    });
}

export function GET(request: Request, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/live', (req: Request) => handleGET(req, context))(request);
}
