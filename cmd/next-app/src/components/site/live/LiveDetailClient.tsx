'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import type { MobileBillSummary } from '@/lib/mobile-dashboard-contract';
import { isValidSiteId } from '@/lib/site-live-data-client';
import { deriveLiveDetailView, type LiveDetailSeed } from '@/lib/site-store/live-detail-view';
import { getSiteStore, type SiteStoreInitialData } from '@/lib/site-store/site-store';
import { useSiteStoreState } from '@/lib/site-store/use-site-store';
import { LiveDetailView, type LiveDetailViewProps } from './LiveDetailView';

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
    nowIso,
    batteryHold,
    batteryNotice,
    solarForecast,
}: LiveDetailClientProps) {
    const router = useRouter();
    const state = useSiteStoreState(siteId, { poll: true, billSummary: true });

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
        }
    }, [siteId, initialStore, billSummarySeed]);

    const seed = useMemo<LiveDetailSeed>(() => ({
        store: initialStore ?? fallbackStore,
        billSummary: billSummarySeed,
        now: new Date(nowIso),
    }), [initialStore, fallbackStore, billSummarySeed, nowIso]);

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
                batteryHold={batteryHold}
                batteryNotice={batteryNotice}
                sankeySnapshotSvg={view.sankeySnapshotSvg}
                sankeyCumulativeSvg={view.sankeyCumulativeSvg}
                solarForecast={solarForecast}
            />
        </div>
    );
}
