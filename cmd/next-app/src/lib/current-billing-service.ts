import { readBillingAvailability } from '@/lib/billing-availability';
import type { BillOutlookHistory } from '@/lib/bill-outlook-history';
import type { UsageData } from '@/lib/energy-repo';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { SiteRepo } from '@/lib/site-repo';
import { getCurrentCycleStart, getNextCycleStart } from '@/lib/billing-cycle';
import {
    MOBILE_DASHBOARD_CONTRACT_VERSION,
    type MobileBillOutlook,
    type MobileBillSummary,
} from '@/lib/mobile-dashboard-contract';
import { buildBillLoadTiming, buildMobileLoadTiming, loadTimingHorizonEnd, summarizeBillUsage, TIMELINE_LOOKBACK_MS } from '@/lib/mobile-bill-summary';
import { readProjectionSchedule, readProjectionTariffIds } from '@/lib/projection-schedule';
import { Schedule } from '@/lib/schedule';
import { buildLoadTimingTimeline } from '@/lib/load-timing-timeline';
import { matchesMobileBillConfiguration, readCurrentMobileSite, readMobileBillConfiguration, readMobileBillRevision } from '@/lib/mobile-bill-revision';
import { getSiteReattributionStatus } from '@/lib/tariff-reattribution';
import { refreshTodayData } from '@/lib/today-refresh';
import { logEvent } from '@/lib/observability';

const BILLING_STALE_AFTER_MS = 60 * 60 * 1000;
const BILLING_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

type CurrentBillingResult =
    | { status: 'not-found' }
    | { status: 'unchanged'; revision: string; energyDataThrough: Date | null }
    | { status: 'current'; summary: MobileBillSummary; revision?: string; energyDataThrough: Date | null };

type CurrentBillingInternalResult =
    | { status: 'not-found' }
    | { status: 'unchanged'; revision: string; energyDataThrough: Date | null }
    | { status: 'current'; summary: MobileBillSummary; usage: UsageData[]; revision?: string; energyDataThrough: Date | null };

export function buildMobileBillOutlook(
    outlook: BillOutlookHistory,
    schedule: Schedule,
    cycleEnd: Date,
    now: Date,
): MobileBillOutlook {
    return {
        ...outlook,
        tariffTimeline: buildLoadTimingTimeline(
            schedule,
            new Date(outlook.observedThrough),
            cycleEnd,
            new Date(Math.min(+now, +cycleEnd)),
        ).map(segment => {
            const match = schedule.getTariffPeriod(new Date(segment.start));
            return {
                ...segment,
                periodName: match?.schedule.name || 'Unknown',
            };
        }),
    };
}

async function readCurrentBillingInternal(siteId: string, {
    includeOutlook = false,
    includeLoadTimingTimeline = true,
    loadTimingHorizonDays,
    acceptRevision,
    refreshStale = false,
}: {
    includeOutlook?: boolean;
    includeLoadTimingTimeline?: boolean;
    loadTimingHorizonDays?: number;
    acceptRevision?: (revision: string, energyDataThrough?: Date | null) => boolean;
    refreshStale?: boolean;
}): Promise<CurrentBillingInternalResult> {
    const siteRepo = new SiteRepo();
    const { site, config: currentConfig } = acceptRevision !== undefined
        ? await readCurrentMobileSite(siteRepo, siteId)
        : { site: await siteRepo.getSite(siteId), config: null };
    if (!site) return { status: 'not-found' };

    const energyRepo = createEnergyRepo(site.timezone);
    let energyDataThrough: Date | null | undefined;
    if (refreshStale) {
        energyDataThrough = await energyRepo.getLatestTimestamp(siteId);
        if (!energyDataThrough || Date.now() - +energyDataThrough > BILLING_STALE_AFTER_MS) {
            const ageMs = energyDataThrough ? Date.now() - +energyDataThrough : null;
            const refresh = await refreshTodayData(siteId, { minIntervalMs: BILLING_REFRESH_INTERVAL_MS });
            logEvent('info', 'integration.billing.refresh', { status: refresh.status, ageMs });
            energyDataThrough = await energyRepo.getLatestTimestamp(siteId);
        }
    }
    const now = new Date();
    const billingDay = site.billing_start_day || 1;
    const cycleStart = getCurrentCycleStart(billingDay, now, site.timezone);
    const cycleEnd = getNextCycleStart(billingDay, cycleStart, site.timezone);
    // Every caller's load timing walks days ahead, so each needs the plans in effect then, and
    // its revision must change when a future plan is edited.
    const projection = await readProjectionSchedule(
        site,
        new Date(Math.min(includeOutlook ? +cycleStart : +now, +now - TIMELINE_LOOKBACK_MS)),
        loadTimingHorizonEnd(now, cycleEnd, Boolean(currentConfig), loadTimingHorizonDays),
    );
    const schedule = projection.schedule;
    const beforeReattribution = currentConfig ? await getSiteReattributionStatus(siteId) : undefined;
    const before = currentConfig
        ? await readMobileBillRevision(site, currentConfig, schedule, cycleStart, cycleEnd, now, includeOutlook,
            beforeReattribution, projection.selections)
        : null;
    if (before && acceptRevision?.(before, energyDataThrough)) {
        return { status: 'unchanged', revision: before, energyDataThrough: energyDataThrough ?? null };
    }
    const [billing, currencyCode, latest, fetchedReattribution] = await Promise.all([
        readBillingAvailability(async () => includeOutlook
            ? energyRepo.getBillOutlook(siteId, cycleStart, cycleEnd)
            : { usage: await energyRepo.getUsageByTOU(siteId, cycleStart, cycleEnd), outlook: null },
            { usage: [], outlook: null }),
        currentConfig ? Promise.resolve(currentConfig.currency) : siteRepo.getSiteCurrencyCode(siteId),
        energyDataThrough === undefined ? energyRepo.getLatestTimestamp(siteId) : Promise.resolve(energyDataThrough),
        beforeReattribution === undefined ? getSiteReattributionStatus(siteId) : Promise.resolve(beforeReattribution),
    ]);
    let tariffReattribution = fetchedReattribution;
    let revision: string | undefined;
    if (before && billing.status === 'complete') {
        try {
            const [afterConfig, afterReattribution, afterSelections] = await Promise.all([
                readMobileBillConfiguration(siteId),
                getSiteReattributionStatus(siteId),
                readProjectionTariffIds(site, projection.dates),
            ]);
            tariffReattribution = afterReattribution;
            const after = afterConfig && matchesMobileBillConfiguration(site, afterConfig)
                ? await readMobileBillRevision(site, afterConfig, schedule, cycleStart, cycleEnd, now, includeOutlook,
                    afterReattribution, afterSelections)
                : null;
            // A writer may commit between the validator read and billing.
            // In that case the response must not authorize later reuse.
            if (before === after) revision = before;
        } catch (error) {
            // The bill is still usable; only its later reuse is lost.
            console.warn('[current-billing] revision check failed:', error);
        }
    }
    const usage = billing.value.usage;
    // Keep the advertised watermark aligned with the usage snapshot so a concurrent import
    // finishing after usage but before `getLatestTimestamp` cannot hide samples from delta merges.
    const observedThrough = billing.value.outlook?.observedThrough
        ? new Date(billing.value.outlook.observedThrough)
        : null;
    // `buildBillOutlook` reports exclusive `lastSample + 5m`; convert to inclusive last-sample watermark.
    const inclusiveObservedThrough = observedThrough && Number.isFinite(+observedThrough)
        ? new Date(+observedThrough - 300_000)
        : null;
    const effectiveThrough = inclusiveObservedThrough
        ? (latest && +latest < +inclusiveObservedThrough ? latest : inclusiveObservedThrough)
        : latest;
    const { estimatedCost, periods } = summarizeBillUsage(usage);
    const timingParams = { schedule, usage, now, timezone: site.timezone };
    let loadTiming: MobileBillSummary['loadTiming'] = null;
    if (billing.status === 'complete') {
        loadTiming = includeLoadTimingTimeline
            ? buildMobileLoadTiming({
                ...timingParams,
                cycleEnd,
                energyDataThrough: effectiveThrough,
                hasRevision: includeOutlook && Boolean(revision),
                lookaheadDays: loadTimingHorizonDays,
            })
            : buildBillLoadTiming(timingParams);
    }

    const summary: MobileBillSummary = {
        version: MOBILE_DASHBOARD_CONTRACT_VERSION,
        ...(includeOutlook && revision ? { revision } : {}),
        site: { id: site.id, name: site.name, timezone: site.timezone },
        currentBill: {
            status: billing.status,
            estimatedCost,
            currency: currencyCode || 'USD',
            cycleStart: cycleStart.toISOString(),
            cycleEnd: cycleEnd.toISOString(),
            periods,
        },
        loadTiming,
        ...(tariffReattribution ? { tariffReattribution } : {}),
        ...(includeOutlook ? { outlook: billing.status === 'complete' && billing.value.outlook
            ? buildMobileBillOutlook(billing.value.outlook, schedule, cycleEnd, now)
            : null } : {}),
        sources: {
            calculatedAt: now.toISOString(),
            energyDataThrough: effectiveThrough?.toISOString() ?? null,
        },
    };
    return { status: 'current', summary, usage, revision, energyDataThrough: effectiveThrough };
}

export async function readCurrentBilling(siteId: string, options: {
    includeOutlook?: boolean;
    includeLoadTimingTimeline?: boolean;
    loadTimingHorizonDays?: number;
    acceptRevision?: (revision: string, energyDataThrough?: Date | null) => boolean;
    refreshStale?: boolean;
}): Promise<CurrentBillingResult> {
    const result = await readCurrentBillingInternal(siteId, options);
    if (result.status !== 'current') return result;
    return {
        status: 'current',
        summary: result.summary,
        revision: result.revision,
        energyDataThrough: result.energyDataThrough,
    };
}

/**
 * Internal SSR helper so `/site/[id]` can obtain `{ summary, usage }` from
 * `EnergyRepo.getBillOutlook` in one bounded DB read.
 */
export async function readCurrentBillingWithUsage(siteId: string): Promise<
    | { status: 'not-found' }
    | { status: 'current'; summary: MobileBillSummary; usage: UsageData[]; energyDataThrough: Date | null }
> {
    const result = await readCurrentBillingInternal(siteId, {
        includeOutlook: true,
        includeLoadTimingTimeline: false,
    });
    if (result.status !== 'current') return { status: 'not-found' };
    return {
        status: 'current',
        summary: result.summary,
        usage: result.usage,
        energyDataThrough: result.energyDataThrough,
    };
}
