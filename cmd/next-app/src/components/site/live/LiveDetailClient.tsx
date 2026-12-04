'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { formatSiteDate } from '@/lib/date-utils';
import type { MobileBillSummary } from '@/lib/mobile-dashboard-contract';
import { isValidSiteId } from '@/lib/site-live-data-client';
import { deriveLiveDetailView, type LatestStoredReadingSeed, type LiveDetailSeed } from '@/lib/site-store/live-detail-view';
import { getSiteStore, type SiteStoreInitialData } from '@/lib/site-store/site-store';
import { useSiteStoreState } from '@/lib/site-store/use-site-store';
import { useVisiblePolling } from '@/lib/use-visible-polling';
import { LiveDetailView, type LiveDetailViewProps } from './LiveDetailView';

const BATTERY_HOLD_POLL_INTERVAL_MS = 60_000;
const MISSING_FORECAST_RETRY_MS = 15_000;
const FORECAST_CHECK_INTERVAL_MS = 5 * 60_000;
const FORECAST_REFRESH_INTERVAL_MS = 60 * 60_000;

interface BatteryHoldApiResponse {
    hold?: {
        mode: 'auto' | 'timer';
        target_reserve: number;
        original_reserve: number;
        created_at: string;
        safety_expires_at: string;
    } | null;
    notice?: {
        target_reserve: number;
        cancelled_observed_reserve?: number | null;
    } | null;
}

export function ReadingsAsOf({ asOf, timezone, checking }: { asOf: Date | null; timezone: string; checking: boolean }) {
    const time = asOf
        ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone }).format(asOf)
        : null;
    const parts = [time ? `Readings as of ${time}.` : 'No readings stored yet.', checking ? 'Checking Tesla for newer readings.' : null];
    return <p role="status" className="text-xs text-gray-500 dark:text-gray-400">{parts.filter(Boolean).join(' ')}</p>;
}

export interface LiveDetailClientProps {
    siteId: string;
    initialStore: SiteStoreInitialData | null;
    fallbackStore: SiteStoreInitialData;
    billSummarySeed: MobileBillSummary | null;
    latestStoredReading?: LatestStoredReadingSeed | null;
    nowIso: string;
    batteryHold: LiveDetailViewProps['batteryHold'];
    batteryNotice: LiveDetailViewProps['batteryNotice'];
    solarForecast?: LiveDetailViewProps['solarForecast'];
}

export function LiveDetailClient({
    siteId,
    initialStore,
    fallbackStore,
    billSummarySeed,
    latestStoredReading = null,
    nowIso,
    batteryHold,
    batteryNotice,
    solarForecast,
}: LiveDetailClientProps) {
    const router = useRouter();
    const state = useSiteStoreState(siteId, { poll: true, billSummary: true });

    const [liveBatteryHold, setLiveBatteryHold] = useState(batteryHold);
    const [liveBatteryNotice, setLiveBatteryNotice] = useState(batteryNotice);
    const [prevBatteryProps, setPrevBatteryProps] = useState({ batteryHold, batteryNotice });
    if (prevBatteryProps.batteryHold !== batteryHold || prevBatteryProps.batteryNotice !== batteryNotice) {
        setPrevBatteryProps({ batteryHold, batteryNotice });
        setLiveBatteryHold(batteryHold);
        setLiveBatteryNotice(batteryNotice);
    }

    const holdInFlightRef = useRef(false);
    const holdAbortRef = useRef<AbortController | null>(null);
    useEffect(() => () => {
        holdAbortRef.current?.abort();
        holdAbortRef.current = null;
    }, []);

    const refreshBatteryHold = useCallback(async () => {
        if (typeof window === 'undefined' || !isValidSiteId(siteId) || holdInFlightRef.current) return;
        holdInFlightRef.current = true;
        const controller = new AbortController();
        holdAbortRef.current = controller;
        try {
            const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/battery-hold`, {
                cache: 'no-store',
                signal: controller.signal,
            });
            if (!res.ok || controller.signal.aborted) return;
            const data = (await res.json()) as BatteryHoldApiResponse;
            if (controller.signal.aborted) return;
            setLiveBatteryHold(data.hold ? {
                mode: data.hold.mode,
                target_reserve: data.hold.target_reserve,
                original_reserve: data.hold.original_reserve,
                created_at: data.hold.created_at,
                safety_expires_at: data.hold.safety_expires_at,
            } : null);
            setLiveBatteryNotice(data.notice ? {
                current: data.notice.cancelled_observed_reserve ?? data.notice.target_reserve,
            } : null);
        } catch {
            // Keep the last known Battery Saver state on transient errors or abort.
        } finally {
            if (holdAbortRef.current === controller) holdAbortRef.current = null;
            holdInFlightRef.current = false;
        }
    }, [siteId]);

    useVisiblePolling(refreshBatteryHold, BATTERY_HOLD_POLL_INTERVAL_MS, { immediate: false });

    useEffect(() => {
        if (typeof window === 'undefined' || !isValidSiteId(siteId)) return;
        const store = getSiteStore(siteId);
        if (initialStore) {
            store.hydrate(initialStore);
        } else {
            store.endHydrationWait();
        }
        if (billSummarySeed) {
            store.hydrateBillSummary(billSummarySeed);
        } else if (!store.getState().billSummary) {
            void store.refreshBillSummary();
        }
    }, [siteId, initialStore, billSummarySeed]);

    const seed = useMemo<LiveDetailSeed>(() => ({
        store: initialStore ?? fallbackStore,
        billSummary: billSummarySeed,
        latestStoredReading,
        now: new Date(nowIso),
    }), [initialStore, fallbackStore, billSummarySeed, latestStoredReading, nowIso]);

    const view = useMemo(() => deriveLiveDetailView(state, seed), [state, seed]);

    const refreshedUnauthorizedRef = useRef(false);
    useEffect(() => {
        if (view.unauthorized && !refreshedUnauthorizedRef.current) {
            refreshedUnauthorizedRef.current = true;
            router.refresh();
        } else if (!view.unauthorized) {
            refreshedUnauthorizedRef.current = false;
        }
    }, [view.unauthorized, router]);

    // Refresh server props once per site-local day rollover so effective tariffs (scheduled plan
    // changes at midnight), prior-cycle balances, and the new day's solar forecast stay current.
    const currentSiteDay = formatSiteDate(view.now, view.siteTimezone);
    const seedSiteDay = formatSiteDate(new Date(nowIso), view.siteTimezone);
    const refreshedRolloverDayRef = useRef<string | null>(null);
    useEffect(() => {
        if (currentSiteDay === seedSiteDay || refreshedRolloverDayRef.current === currentSiteDay) return;
        refreshedRolloverDayRef.current = currentSiteDay;
        router.refresh();
    }, [currentSiteDay, seedSiteDay, router]);

    // Revalidate the SSR solar forecast once shortly after mount when the cache was missing
    // (picking up the server's `after(...)` background fetch), and hourly while visible for updates.
    const lastServerRenderAtRef = useRef(Date.parse(nowIso));
    useEffect(() => {
        const parsed = Date.parse(nowIso);
        if (Number.isFinite(parsed)) lastServerRenderAtRef.current = parsed;
    }, [nowIso]);

    const retriedMissingForecastRef = useRef(false);
    useEffect(() => {
        if (solarForecast) {
            retriedMissingForecastRef.current = false;
            return;
        }
        if (retriedMissingForecastRef.current) return;
        const timer = window.setTimeout(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            retriedMissingForecastRef.current = true;
            router.refresh();
        }, MISSING_FORECAST_RETRY_MS);
        return () => window.clearTimeout(timer);
    }, [solarForecast, router]);

    const refreshStaleForecast = useCallback(() => {
        if (!solarForecast) return;
        const nowMs = Date.now();
        if (nowMs - lastServerRenderAtRef.current < FORECAST_REFRESH_INTERVAL_MS) return;
        lastServerRenderAtRef.current = nowMs;
        router.refresh();
    }, [solarForecast, router]);

    useVisiblePolling(refreshStaleForecast, FORECAST_CHECK_INTERVAL_MS, { immediate: false });

    return (
        <div className="space-y-6">
            <ReadingsAsOf asOf={view.asOf} timezone={view.siteTimezone} checking={view.checking} />
            {view.connectionRequired && (
                <Alert variant="warning">
                    <AlertTitle>Reconnect Tesla to update your data.</AlertTitle>
                    <AlertDescription>
                        Stored data is still available. Check each reading’s timestamp.{' '}
                        <Link
                            tabIndex={0}
                            href={`/login?callback=${encodeURIComponent(`/site/${siteId}/live`)}`}
                            prefetch={false}
                            className="font-medium underline"
                        >
                            Reconnect Tesla
                        </Link>
                    </AlertDescription>
                </Alert>
            )}
            <LiveDetailView
                siteId={view.siteId}
                siteName={view.siteName}
                siteTimezone={view.siteTimezone}
                batterySoC={view.batterySoC}
                batteryPower={view.batteryPower}
                solarPower={view.solarPower}
                gridPower={view.gridPower}
                loadPower={view.loadPower}
                today={view.today}
                todayPricingUnavailable={view.todayPricingUnavailable}
                cyclePricingUnavailable={view.cyclePricingUnavailable}
                waitingForTodayReading={view.waitingForTodayReading}
                todayTotals={view.todayTotals}
                todayChartRows={view.todayChartRows}
                todayStart={view.todayStart}
                todayEnd={view.todayEnd}
                now={view.now}
                hasTariff={view.hasTariff}
                loadTiming={view.loadTiming}
                batteryHold={liveBatteryHold}
                batteryNotice={liveBatteryNotice}
                sankeySnapshotSvg={view.sankeySnapshotSvg}
                sankeyCumulativeSvg={view.sankeyCumulativeSvg}
                solarForecast={solarForecast}
            />
        </div>
    );
}
