import { Temporal } from '@js-temporal/polyfill';
import { NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { formatSiteDate, getSiteMidnight, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { dayRecordJson } from '@/lib/day-records';
import { dayRecordsEtag, ifNoneMatchMatches, versionsMatchRows } from '@/lib/day-records-http-cache';
import { pool } from '@/lib/db';
import { readEnergyHistoryDays } from '@/lib/history-day-reads';
import { historyReadStatsFields, newHistoryReadStats } from '@/lib/history-read-stats';
import { readMobileHistoryRevision, type MobileHistoryRevision } from '@/lib/mobile-history-revision';
import { logEvent, observeRoute, setLogContext, setRequestMetrics } from '@/lib/observability';
import { CompactHistoryStore, type DayVersion } from '@/lib/prototypes/compact-history-store';
import { withRequestContext } from '@/lib/request-context';
import { SiteRepo } from '@/lib/site-repo';
import { isTeslaAuthError } from '@/lib/tesla-client';
import { isTeslaConnectionRequired } from '@/lib/tesla-refresh-outcome';
import { refreshTodayData, type RefreshTodayResult } from '@/lib/today-refresh';
import {
    latestTodaySample,
    MOBILE_ENERGY_STALE_AFTER_MS,
    MOBILE_FOLLOWED_IMPORT_WINDOW_MS,
    MOBILE_FORCED_IMPORT_TIMEOUT_MS,
    MOBILE_STALE_RETRY_INTERVAL_MS,
    resolveHistoryRefreshStatus,
} from '@/lib/today-refresh-status';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ROUTE = '/api/site/[id]/days/today/refresh';
const NO_STORE = 'private, no-store';

interface TodayRefreshBody {
    force: boolean;
    checkOnly: boolean;
    knownEtag: string | null;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
    const text = JSON.stringify(body);
    setRequestMetrics({ responseBytes: Buffer.byteLength(text) });
    return new NextResponse(text, {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': NO_STORE, ...headers },
    });
}

async function parseRefreshBody(request: Request): Promise<{ ok: true; value: TodayRefreshBody } | { ok: false; error: string }> {
    const raw = await request.text();
    if (raw.trim() === '') {
        return { ok: true, value: { force: false, checkOnly: false, knownEtag: null } };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { ok: false, error: 'Invalid JSON' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Invalid request' };
    }
    const { force, checkOnly, knownEtag } = parsed as Record<string, unknown>;
    if (force !== undefined && typeof force !== 'boolean') {
        return { ok: false, error: 'Invalid force' };
    }
    if (checkOnly !== undefined && typeof checkOnly !== 'boolean') {
        return { ok: false, error: 'Invalid checkOnly' };
    }
    if (knownEtag !== undefined && knownEtag !== null && typeof knownEtag !== 'string') {
        return { ok: false, error: 'Invalid knownEtag' };
    }
    if (force === true && checkOnly === true) {
        return { ok: false, error: 'force and checkOnly cannot both be true' };
    }
    return {
        ok: true,
        value: {
            force: force === true,
            checkOnly: checkOnly === true,
            knownEtag: typeof knownEtag === 'string' && knownEtag.trim() !== '' ? knownEtag : null,
        },
    };
}

export function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return observeRoute(ROUTE, (req: Request) => handlePOST(req, context))(request);
}

async function handlePOST(request: Request, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return withRequestContext(async () => {
        try {
            const { id: siteId } = await context.params;
            if (!siteId) {
                return json({ error: 'Missing siteId' }, 400);
            }
            setLogContext({ siteId });
            if (!(await verifySiteAccess(siteId))) {
                return json({ error: 'Unauthorized' }, 401);
            }

            const parsedBody = await parseRefreshBody(request);
            if (!parsedBody.ok) {
                return json({ error: parsedBody.error }, 400);
            }
            const { force, checkOnly, knownEtag } = parsedBody.value;

            const siteRepo = new SiteRepo();
            const site = await siteRepo.getSite(siteId);
            if (!site) {
                return json({ error: 'Site not found' }, 404);
            }

            const timeZone = site.timezone || 'UTC';
            const now = new Date();
            const today = Temporal.PlainDate.from(formatSiteDate(now, timeZone));
            const todayStr = today.toString();
            const siteMidnight = parseSiteLocalDateToMidnight(todayStr, timeZone);
            const tomorrowMidnight = parseSiteLocalDateToMidnight(today.add({ days: 1 }).toString(), timeZone);
            const store = new CompactHistoryStore(pool);

            const readMetadata = async (asOf: Date): Promise<[DayVersion[], MobileHistoryRevision]> =>
                Promise.all([
                    store.getDayVersions(siteId, siteMidnight, tomorrowMidnight, asOf),
                    readMobileHistoryRevision(siteId, siteMidnight, asOf, siteMidnight),
                ]);

            let versions: DayVersion[] = [];
            let history: MobileHistoryRevision | null = null;
            let latestBefore: Date | null = null;
            let historyEnd = now;
            let metadataConsistent = true;
            let result: RefreshTodayResult['status'] | undefined;
            let importDurationMs: number | undefined;
            let importError: string | undefined;

            if (checkOnly) {
                // Read the lease before history, so a finished import's commit is visible.
                const followed = await siteRepo.getImportStatus(siteId);
                [versions, history] = await readMetadata(now);
                latestBefore = latestTodaySample(history.latest, siteMidnight);
                const isStale = !latestBefore || +now - +latestBefore > MOBILE_ENERGY_STALE_AFTER_MS;
                if (followed.isImporting) {
                    result = 'in-flight';
                } else if (isStale && +now - followed.lastImportAt > MOBILE_FOLLOWED_IMPORT_WINDOW_MS) {
                    result = 'error';
                    importError = 'The followed import released without recording success.';
                }
            } else {
                let shouldRefresh = force;
                if (!force) {
                    [versions, history] = await readMetadata(now);
                    latestBefore = latestTodaySample(history.latest, siteMidnight);
                    shouldRefresh = !latestBefore || +now - +latestBefore > MOBILE_ENERGY_STALE_AFTER_MS;
                }

                if (shouldRefresh) {
                    const startedAt = Date.now();
                    try {
                        const refreshed = await refreshTodayData(
                            siteId,
                            force
                                ? {
                                    force: true,
                                    timeoutMs: MOBILE_FORCED_IMPORT_TIMEOUT_MS,
                                    ...(process.env.MOBILE_MANUAL_IMPORT_NO_COOLDOWN === 'true' ? { skipCooldown: true } : {}),
                                }
                                : { minIntervalMs: MOBILE_STALE_RETRY_INTERVAL_MS },
                        );
                        result = refreshed.status;
                        importError = refreshed.errorMessage;
                    } catch (error) {
                        result = isTeslaConnectionRequired(error) ? 'connection-required' : 'error';
                        importError = error instanceof Error ? error.message : String(error);
                    } finally {
                        importDurationMs = Date.now() - startedAt;
                    }

                    if (result === 'connection-required' || result === 'no-tokens') {
                        logEvent('warn', 'mobile.history.checked', {
                            manual: force,
                            followUp: checkOnly,
                            outcome: 'failed',
                            importResult: result,
                            importDurationMs,
                            importError,
                            energyBefore: latestBefore?.toISOString() ?? null,
                            energyAfter: null,
                        });
                        return json(
                            { error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' },
                            409,
                            { 'X-PWUsage-History-Refresh': 'failed' },
                        );
                    }

                    const completedAt = new Date();
                    if (+getSiteMidnight(completedAt, timeZone) === +siteMidnight) {
                        historyEnd = completedAt;
                    }
                    try {
                        [versions, history] = await readMetadata(historyEnd);
                    } catch (error) {
                        metadataConsistent = false;
                        console.warn('[site-today-refresh] metadata reread failed:', error);
                    }
                }
            }

            const latestAfter = latestTodaySample(history?.latest, siteMidnight);
            const historyStatus = resolveHistoryRefreshStatus(result, latestAfter, historyEnd, siteMidnight);

            logEvent(result === 'error' ? 'warn' : 'info', 'mobile.history.checked', {
                manual: force,
                followUp: checkOnly,
                outcome: historyStatus,
                importResult: result ?? 'not-requested',
                importDurationMs,
                importError,
                energyBefore: latestBefore?.toISOString() ?? null,
                energyAfter: latestAfter?.toISOString() ?? null,
            });

            if (versions.length > 1) {
                metadataConsistent = false;
            }
            const etag = metadataConsistent
                ? dayRecordsEtag({
                    siteId,
                    timeZone,
                    from: todayStr,
                    through: todayStr,
                    nextFrom: null,
                    versions,
                })
                : null;

            if (etag && metadataConsistent && knownEtag && ifNoneMatchMatches(knownEtag, etag)) {
                setRequestMetrics({ notModified: true, storedDays: versions.length });
                return json(
                    {
                        version: 1,
                        timeZone,
                        status: historyStatus,
                        unchanged: true,
                        day: null,
                        etag,
                    },
                    200,
                    { 'X-PWUsage-History-Refresh': historyStatus },
                );
            }

            const stats = newHistoryReadStats();
            const rows = await readEnergyHistoryDays({
                siteId,
                timeZone,
                from: siteMidnight,
                end: tomorrowMidnight,
                changedSince: null,
                limit: 1,
                stats,
            });
            setRequestMetrics({ ...historyReadStatsFields(stats), storedDays: rows.length });

            const settledEmptyStarts = new Set(versions.filter(v => v.settledEmpty).map(v => +v.dayStart));
            const day = rows[0] ? dayRecordJson(rows[0], timeZone, settledEmptyStarts) : null;
            const consistent = Boolean(etag) && metadataConsistent && versionsMatchRows(versions, rows);

            return json(
                {
                    version: 1,
                    timeZone,
                    status: historyStatus,
                    unchanged: false,
                    day,
                    etag: consistent ? etag : null,
                },
                200,
                { 'X-PWUsage-History-Refresh': historyStatus },
            );
        } catch (error) {
            console.error('[site-today-refresh] request failed:', error);
            if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) {
                return json(
                    { error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' },
                    409,
                    { 'X-PWUsage-History-Refresh': 'failed' },
                );
            }
            return json({ error: 'Failed to refresh today data' }, 500);
        }
    });
}
