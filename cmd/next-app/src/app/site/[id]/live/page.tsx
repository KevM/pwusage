import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { after } from 'next/server';
import { BatteryHoldRepo } from '@/lib/battery-hold-repo';
import { SiteRepo } from '@/lib/site-repo';
import type { SiteWithTariffs } from '@/lib/db-types';
import { verifySiteAccess } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { callbackPathWithQuery } from '@/lib/callback-path';
import { readCurrentBilling } from '@/lib/current-billing-service';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { energyToAveragePower } from '@/lib/energy-utils';
import type { LatestStoredReadingSeed } from '@/lib/site-store/live-detail-view';
import { loadAuthorizedSiteStoreData } from '@/lib/site-store/load-site-store-initial';
import type { SiteStoreInitialData } from '@/lib/site-store/site-store';
import { getSolarForecastForSite } from '@/lib/solar-forecast-service';
import { errorFields, logEvent } from '@/lib/observability';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { LiveDetailClient } from '@/components/site/live/LiveDetailClient';
import { PageBreadcrumbs } from '@/components/PageBreadcrumbs';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';

export const metadata: Metadata = { title: 'Live Detail | Powerwall Usage' };

export const dynamic = 'force-dynamic';

function LiveDetailFallback() {
    return (
        <div role="status" className="space-y-6">
            <p className="text-xs text-gray-500 dark:text-gray-400">Loading live details…</p>
        </div>
    );
}

async function LiveDetailContent({ site }: { site: SiteWithTariffs }) {
    const now = new Date();
    const holdRepo = new BatteryHoldRepo();

    const [initialStore, billingResult, activeHold, activeNotice, forecastResult] = await Promise.all([
        loadAuthorizedSiteStoreData(site.id),
        readCurrentBilling(site.id, { includeOutlook: false, includeLoadTimingTimeline: false })
            .catch((error: unknown) => {
                logEvent('warn', 'live.bill-summary-failed', { siteId: site.id, error: errorFields(error) });
                return null;
            }),
        holdRepo.getActiveHold(site.id),
        holdRepo.getLatestCancelledUnacked(site.id),
        // Cached forecast only: the page never waits on Open-Meteo.
        getSolarForecastForSite(site, {
            now,
            allowBlockingRefresh: false,
            scheduleBackground: (fn) => { try { after(fn); } catch { /* outside request lifecycle */ } },
        }).catch((error: unknown) => {
            logEvent('warn', 'live.solar-forecast-failed', { siteId: site.id, error: errorFields(error) });
            return { status: 'none' as const };
        }),
    ]);

    const solarForecast = forecastResult.status === 'ready'
        ? { intervals: forecastResult.intervals, attribution: forecastResult.attribution }
        : null;

    const fallbackStore: SiteStoreInitialData = {
        site: {
            id: site.id,
            name: site.name,
            timezone: site.timezone || 'UTC',
            billingStartDay: site.billing_start_day || 1,
            sankeyRenderer: site.sankey_renderer ?? null,
        },
        tariffs: site.tariffs ?? [],
        priorCycle: null,
        today: null,
        todayEtag: null,
        yesterday: null,
        power: null,
    };

    const billSummarySeed = billingResult?.status === 'current' ? billingResult.summary : null;

    // For sites disconnected for >2 calendar days (today and yesterday both absent), fetch the
    // bounded latest-energy snapshot so the page retains its last timestamped reading without
    // adding any DB read on active sites.
    let latestStoredReading: LatestStoredReadingSeed | null = null;
    if (!initialStore?.today && !initialStore?.yesterday) {
        try {
            const latest = await createEnergyRepo(site.timezone || 'UTC').getLatestEnergyData(site.id, now);
            if (latest) {
                latestStoredReading = {
                    timestamp: latest.timestamp.toISOString(),
                    solarPower: energyToAveragePower(latest.solarPower),
                    loadPower: energyToAveragePower(latest.loadPower),
                    gridPower: energyToAveragePower(latest.gridPower),
                    batteryPower: energyToAveragePower(latest.batteryPower),
                    batterySoc: latest.batterySoc ?? null,
                };
            }
        } catch (error: unknown) {
            logEvent('warn', 'live.latest-reading-failed', { siteId: site.id, error: errorFields(error) });
        }
    }

    return (
        <LiveDetailClient
            siteId={site.id}
            initialStore={initialStore}
            fallbackStore={fallbackStore}
            billSummarySeed={billSummarySeed}
            latestStoredReading={latestStoredReading}
            nowIso={now.toISOString()}
            batteryHold={activeHold ? {
                mode: activeHold.mode,
                target_reserve: activeHold.target_reserve,
                original_reserve: activeHold.original_reserve,
                created_at: activeHold.created_at.toISOString(),
                safety_expires_at: activeHold.safety_expires_at.toISOString(),
            } : null}
            batteryNotice={activeNotice ? { current: activeNotice.cancelled_observed_reserve ?? activeNotice.target_reserve } : null}
            solarForecast={solarForecast}
        />
    );
}

export default async function SiteLivePage({
    params,
    searchParams
}: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ action?: string }>;
}) {
    const { id } = await params;
    const query = await searchParams;
    const reason = await resolveReauthReason();
    if (reason) {
        return <SignInRequired reason={reason} callbackPath={callbackPathWithQuery(`/site/${id}/live`, query)} />;
    }

    const hasAccess = await verifySiteAccess(id);
    if (!hasAccess) {
        return (
            <PageShell maxWidth="xl" className="flex items-center justify-center">
                <SectionCard className="w-full" title="Unauthorized" description="You do not have permission to view this site.">
                    <div className="space-y-4">
                        <Alert variant="danger">
                            <AlertTitle>Access denied</AlertTitle>
                            <AlertDescription>Your account is not authorized for this site.</AlertDescription>
                        </Alert>
                        <Link tabIndex={0} href="/products"><Button renderAs="span" variant="outline">Return to My Products</Button></Link>
                    </div>
                </SectionCard>
            </PageShell>
        );
    }

    const siteRepo = new SiteRepo();
    const site = await siteRepo.getSite(id);

    if (!site) {
        return (
            <PageShell maxWidth="xl">
                <SectionCard title="Site not found"><p className="text-sm">No site exists for the given id.</p></SectionCard>
            </PageShell>
        );
    }

    return (
        <PageShell maxWidth="2xl" padding="none" className="px-4 py-4 md:px-8 md:pt-2 md:pb-6 lg:px-24 lg:pt-2 lg:pb-6">
            <div className="space-y-6">
                <PageBreadcrumbs items={[{ label: site.name, href: `/site/${id}` }, { label: 'Live' }]} />
                <PageHeader title="Live detail" density="compact" />
                <Suspense fallback={<LiveDetailFallback />}>
                    <LiveDetailContent site={site} />
                </Suspense>
            </div>
        </PageShell>
    );
}
