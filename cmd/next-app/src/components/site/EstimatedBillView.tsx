'use client';

import { ReactNode } from 'react';
import { BillEstimateHeaderCard } from '@/components/site/bill/BillEstimateHeaderCard';
import { BillOutlookLanesCard } from '@/components/site/bill/BillOutlookLanesCard';
import { BillPlannedEvCallout } from '@/components/site/bill/BillPlannedEvCallout';
import { BillSavingsCallout } from '@/components/site/bill/BillSavingsCallout';
import { H2 } from '@/components/ui/Typography';
import type { EvCalendarForecastDTO } from '@/lib/ev-calendar/ev-calendar-forecast-service';
import {
    buildBillSavingsPresentation,
    formatCycleSubtitle,
    formatObservedThrough,
    formatProjectionBasis,
    getDaysLeft,
} from '@/lib/bill-outlook-presentation';
import type { BillOutlookViewModel } from '@/lib/bill-outlook-service';

interface EstimatedBillViewProps {
    billSummarySlot: ReactNode;
    billNavSlot: ReactNode;
    savingsSlot?: ReactNode;
    outlookModel?: BillOutlookViewModel | null;
    plannedEvForecast?: EvCalendarForecastDTO | null;
}

export function EstimatedBillView({
    billSummarySlot,
    billNavSlot,
    savingsSlot,
    outlookModel = null,
    plannedEvForecast = null,
}: EstimatedBillViewProps) {
    const showOutlook = Boolean(outlookModel && !outlookModel.isIncompleteAttribution);
    const daysLeft = outlookModel
        ? getDaysLeft(outlookModel.now, outlookModel.cycleEnd, outlookModel.timeZone)
        : null;
    const savings = outlookModel
        ? buildBillSavingsPresentation(outlookModel, daysLeft)
        : null;
    const observed = outlookModel?.observedThrough
        ? formatObservedThrough(outlookModel.observedThrough, outlookModel.timeZone, outlookModel.now)
        : null;

    return (
        <div className="space-y-6 max-w-6xl mx-auto">
            <div className="flex flex-wrap justify-between items-center mb-4 gap-4">
                <H2>Estimated Monthly Bill</H2>
                {billNavSlot}
            </div>

            {showOutlook && outlookModel ? (
                <>
                    <BillEstimateHeaderCard model={outlookModel} />
                    {savings ? <BillSavingsCallout savings={savings} /> : null}
                    {plannedEvForecast ? (
                        <BillPlannedEvCallout siteId={outlookModel.siteId} forecast={plannedEvForecast} />
                    ) : null}
                    <BillOutlookLanesCard model={outlookModel} />
                </>
            ) : null}

            {billSummarySlot}
            {savingsSlot}

            {showOutlook && outlookModel ? (
                <footer className="space-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <p>
                        {formatCycleSubtitle(
                            outlookModel.siteName,
                            outlookModel.cycleStart,
                            outlookModel.cycleEnd,
                            outlookModel.timeZone,
                        )}
                    </p>
                    {observed ? (
                        <p className={observed.isStale ? 'font-medium text-amber-700 dark:text-amber-300' : undefined}>
                            {observed.label}
                        </p>
                    ) : null}
                    <p>{formatProjectionBasis(outlookModel.usesSolar, outlookModel.usesHistory)}</p>
                    {outlookModel.usesSolar && outlookModel.solarAttribution ? (
                        <p>
                            Solar forecast:{' '}
                            <a tabIndex={0}
                                href={outlookModel.solarAttribution.url}
                                target="_blank"
                                rel="noreferrer"
                                className="underline underline-offset-2"
                            >
                                {outlookModel.solarAttribution.label}
                            </a>
                        </p>
                    ) : null}
                </footer>
            ) : null}
        </div>
    );
}
