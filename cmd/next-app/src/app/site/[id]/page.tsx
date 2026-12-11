import { SolarAnalysisPanels } from '@/components/site/solar-analysis/SolarAnalysisPanels';
import type { Metadata } from 'next';
import { requiresTeslaReconnect } from '@/lib/tesla-refresh-outcome';
import { getSiteConnectionTokens } from '@/lib/tesla-client-factory';
import { getCurrentUser } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { callbackPathWithQuery } from '@/lib/callback-path';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { TariffTimelineRepo } from '@/lib/tariff-timeline-repo';
import { UserRepo } from '@/lib/user-repo';
import { observePage, setLogContext } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { SiteService } from '@/lib/site-service';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { after } from 'next/server';
import type { ReactNode } from 'react';

import { BillSummary } from '@/components/BillSummary';
import { loadBillOutlookViewModel, type BillOutlookViewModel } from '@/lib/bill-outlook-service';
import { pricePreviewBill, warmPreviewBillPricing } from '@/lib/bill-pricing-wasm';
import { summarizeBillUsage } from '@/lib/mobile-bill-summary';
import { MOBILE_DASHBOARD_CONTRACT_VERSION, type MobileBillSummary } from '@/lib/mobile-dashboard-contract';
import { warmPWUsageCoreWasm } from '@/lib/pwusage-core-wasm';
import { getSolarForecastForSite } from '@/lib/solar-forecast-service';
import type { EnergySiteInfo } from '@/lib/tesla-client';
import { DataSyncer } from '@/components/DataSyncer';
import { SiteSetup } from '@/components/SiteSetup';
import { BillDateNav } from '@/components/BillDateNav';

import { SiteTabs } from '@/components/site/SiteTabs';
import { SolarOnboardingBanner } from '@/components/site/SolarOnboardingBanner';
import { EstimatedBillView } from '@/components/site/EstimatedBillView';
import { LazyHistoryTab, LazySettingsView, LazySmartShiftView } from '@/components/site/SiteTabPanels';
import { parseSiteSettingsSection } from '@/lib/site-settings';
import { readCurrentBilling } from '@/lib/current-billing-service';
import {
    EV_FORECAST_BILLING_OPTIONS,
    getEvCalendarForecastForSite,
    type EvCalendarForecastDTO,
} from '@/lib/ev-calendar/ev-calendar-forecast-service';
import { buildSmartShiftPresentation } from '@/lib/smart-shift-presentation';
import { parseSmartShiftJobPick, smartShiftJobCookieName } from '@/lib/smart-shift-job-pick';
import { evaluateSmartShiftForSite } from '@/lib/smart-shift-service';
import { parseSiteTab, type SiteTabId } from '@/lib/site-tabs';
import { historyEarliestDate } from '@/lib/history-days-urls';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';

export const metadata: Metadata = { title: 'Site Overview | Powerwall Usage' };

export const dynamic = 'force-dynamic';
// The project default is 10 s (fluid compute off). A cold Smart Shift render (Wasm fetch,
// calendar sync, two bill reads) plus its after() work runs past that, and each timeout kills
// the instance so the next request is cold again. 60 s is the Hobby cap.
export const maxDuration = 60;

async function loadSettingsTariffTimeline(siteId: string) {
    const currentUser = await getCurrentUser();
    return new TariffTimelineRepo().getTimeline(siteId, currentUser?.id ?? null);
}

export default observePage('/site/[id]', async function SitePage({ params, searchParams }: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ date?: string; view?: string; section?: string; billPricing?: string }>;
}) {
    const { id } = await params;
    const query = await searchParams;
    const callbackPath = callbackPathWithQuery(`/site/${id}`, query);
    const reason = await resolveReauthReason();
    if (reason) return <SignInRequired reason={reason} callbackPath={callbackPath} />;

    setLogContext({ siteId: id });
    const { date: queryDate, view, section, billPricing } = query;
    // The selected tab decides which reads run and which client code loads.
    const activeTab: SiteTabId = parseSiteTab(view);
    const settingsSection = activeTab === 'settings' ? parseSiteSettingsSection(section) : null;
    if (activeTab === 'bill') {
        warmPreviewBillPricing(billPricing);
        if (!queryDate) {
            warmPWUsageCoreWasm();
        }
    } else if (activeTab === 'smart-shift') {
        warmPWUsageCoreWasm();
    }

    const cookieStore = await cookies();
    const siteAuthToken = cookieStore.get('site_auth')?.value;
    const siteRepo = new SiteRepo();
    const siteService = new SiteService({
        siteRepo,
        siteAuthToken
    });

    const result = await siteService.loadSitePageData(id, queryDate, activeTab === 'settings'
        ? { view: activeTab, settingsSection }
        : { view: activeTab });

    if (result.status === 'unauthorized') {
        return (
            <PageShell maxWidth="xl" className="flex items-center justify-center">
                <SectionCard
                    className="w-full"
                    title="Unauthorized"
                    description="You do not have permission to view this site."
                >
                    <div className="space-y-4">
                        <Alert variant="danger">
                            <AlertTitle>Access denied</AlertTitle>
                            <AlertDescription>
                                Your account is not authorized for this site.
                            </AlertDescription>
                        </Alert>
                        <Link tabIndex={0} href="/products">
                            <Button renderAs="span" variant="outline">Return to My Products</Button>
                        </Link>
                    </div>
                </SectionCard>
            </PageShell>
        );
    }

    if (result.status === 'auth-failure') {
        // The site's selected connection can fail while the viewer's own grant
        // is healthy (admin or shared member). Only a viewer who needs to sign
        // in gets the sign-in screen; anyone else sees the site-specific error.
        const lateReason = await resolveReauthReason();
        if (lateReason) return <SignInRequired reason={lateReason} callbackPath={callbackPath} />;
        return (
            <PageShell>
                <Alert variant="danger">
                    <AlertTitle>Tesla connection unavailable</AlertTitle>
                    <AlertDescription>This site’s Tesla connection isn’t working right now. Ask the person who connected it, or the site owner, to sign in and reconnect it.</AlertDescription>
                </Alert>
                <Link tabIndex={0} href="/products">
                    <Button renderAs="span" variant="outline">Return to My Products</Button>
                </Link>
            </PageShell>
        );
    }

    if (result.status === 'not-found') {
        return (
            <PageShell maxWidth="xl" className="flex items-center justify-center">
                <SectionCard
                    className="w-full"
                    title="Site Not Found"
                    description="We could not find a site for the selected id."
                >
                    <div>
                        <Link tabIndex={0} href="/products">
                            <Button renderAs="span" variant="outline">Back to Products</Button>
                        </Link>
                    </div>
                </SectionCard>
            </PageShell>
        );
    }

    if (result.status === 'needs-setup') {
        return <SiteSetup siteId={id} />;
    }

    const {
        site,
        installations,
        billingDay,
        prevDateStr,
        nextDateStr,
        isCurrentPeriod,
        dateRangeLabel,
        currentMonthVal,
        fullBillDateStr,
        usage,
        outlook,
        billingStatus,
        historyRevision,
        activeTariffId,
        activeTouName,
        currencySymbol,
        dateStr,
        start,
        end,
        refDate
    } = result;

    const [connection, memberEmails, tariffTimeline] = await Promise.all([
        getSiteConnectionTokens(id),
        settingsSection === 'people' ? new UserRepo().getSiteMemberEmails(id) : [],
        settingsSection === 'billing' ? loadSettingsTariffTimeline(id) : null,
    ]);
    const reconnectRequired = !connection || requiresTeslaReconnect(connection);

    let tabContent: ReactNode;
    if (activeTab === 'history') {
        tabContent = (
            <LazyHistoryTab
                siteId={id}
                siteName={site.name}
                defaultDate={dateStr}
                siteTimezone={site.timezone}
                earliestDate={historyEarliestDate(site.installed, site.timezone)}
                displayMode={site.timezone_display_mode || 'SITE'}
            />
        );
    } else if (activeTab === 'settings') {
        tabContent = (
            <LazySettingsView
                site={site}
                section={settingsSection}
                date={queryDate}
                installations={installations ?? []}
                memberEmails={memberEmails}
                tariffTimeline={tariffTimeline}
            />
        );
    } else if (activeTab === 'smart-shift') {
        const bgSchedule = (fn: () => Promise<void>) => {
            try {
                after(fn);
            } catch {
                // Outside Next.js request lifecycle (e.g. unit tests).
            }
        };
        // One bill read serves both: the EV forecast's 11-day timeline covers Smart Shift's needs.
        const billing = readCurrentBilling(id, EV_FORECAST_BILLING_OPTIONS);
        const [smartShiftModel, evForecast] = await Promise.all([
            evaluateSmartShiftForSite(id, {
                site,
                billing,
                scheduleBackground: bgSchedule,
                jobPick: parseSmartShiftJobPick(cookieStore.get(smartShiftJobCookieName(id))?.value),
            }),
            getEvCalendarForecastForSite(id, { syncIfStale: true, billing, scheduleBackground: bgSchedule })
                .catch(() => null),
        ]);
        const smartShiftPresentation = smartShiftModel ? buildSmartShiftPresentation(smartShiftModel) : null;
        tabContent = (
            <LazySmartShiftView
                siteId={id}
                initialModel={smartShiftModel}
                initialPresentation={smartShiftPresentation}
                initialEvForecast={evForecast}
            />
        );
    } else {
        const pricedUsage = await pricePreviewBill(usage ?? [], billPricing);
        let outlookModel: BillOutlookViewModel | null = null;
        let plannedEvForecast: EvCalendarForecastDTO | null = null;
        if (isCurrentPeriod && (outlook || billingStatus === 'incomplete-attribution')) {
            const siteJson = site.json as EnergySiteInfo | null;
            const currencyCode = siteJson?.tariff_content_v2?.currency || 'USD';
            const { estimatedCost, periods } = summarizeBillUsage(pricedUsage);
            const now = new Date();
            const summary: MobileBillSummary = {
                version: MOBILE_DASHBOARD_CONTRACT_VERSION,
                site: { id: site.id, name: site.name, timezone: site.timezone },
                currentBill: {
                    status: billingStatus ?? 'complete',
                    estimatedCost,
                    currency: currencyCode,
                    cycleStart: start.toISOString(),
                    cycleEnd: end.toISOString(),
                    periods,
                },
                outlook: outlook ?? null,
                sources: {
                    calculatedAt: now.toISOString(),
                    energyDataThrough: outlook?.observedThrough ?? null,
                },
            };
            const bgSchedule = (fn: () => Promise<void>) => {
                try {
                    after(fn);
                } catch {
                    // Outside Next.js request lifecycle (e.g. unit tests).
                }
            };
            const [solarForecastResult, loadedEvForecast] = await Promise.all([
                getSolarForecastForSite(site, {
                    now,
                    allowBlockingRefresh: false,
                    scheduleBackground: bgSchedule,
                }),
                getEvCalendarForecastForSite(id, { syncIfStale: false, now, scheduleBackground: bgSchedule }).catch(() => null),
            ]);
            plannedEvForecast = loadedEvForecast;
            const solarForecast = solarForecastResult.status === 'ready'
                ? { intervals: solarForecastResult.intervals, attribution: solarForecastResult.attribution }
                : null;
            outlookModel = await loadBillOutlookViewModel({
                site: { id: site.id, name: site.name, timezone: site.timezone },
                summary,
                solarForecast,
                now,
            });
        }
        tabContent = (
            <EstimatedBillView
                outlookModel={outlookModel}
                plannedEvForecast={plannedEvForecast}
                savingsSlot={isCurrentPeriod ? (
                    <SolarAnalysisPanels key={site.id} siteId={site.id} timeZone={site.timezone} surface="bill" />
                ) : null}
                billNavSlot={
                    <BillDateNav
                        siteId={id}
                        billingDay={billingDay}
                        prevDateStr={prevDateStr}
                        nextDateStr={nextDateStr}
                        isCurrentPeriod={isCurrentPeriod}
                        dateRangeLabel={dateRangeLabel}
                        currentMonthVal={currentMonthVal}
                        fullBillDateStr={fullBillDateStr}
                    />
                }
                billSummarySlot={
                    <BillSummary usage={pricedUsage} activeTariffId={activeTariffId} activeTouName={activeTouName} currencySymbol={currencySymbol} />
                }
            />
        );
    }

    return (
        <PageShell maxWidth="7xl" padding="compact">
            <PageHeader
                title={site.name}
                description="Monitor history, billing, and settings for this site."
                className="mb-4"
            />
            {reconnectRequired ? <Alert className="mb-4">
                <AlertTitle>Reconnect Tesla to update your data.</AlertTitle>
                <AlertDescription>Stored history is still available. Check each reading’s timestamp.</AlertDescription>
                <Link tabIndex={0} href={`/login?callback=${encodeURIComponent(`/site/${id}`)}`} prefetch={false}>Reconnect Tesla</Link>
            </Alert> : activeTab !== 'settings' && (
                <DataSyncer siteId={id} siteTimezone={site.timezone} start={start} end={end} viewDate={refDate} historyRevision={historyRevision} refreshPage={activeTab !== 'smart-shift'} />
            )}

            <SolarOnboardingBanner siteId={id} />

            <SiteTabs activeTab={activeTab}>
                {tabContent}
            </SiteTabs>
        </PageShell>
    );
});
