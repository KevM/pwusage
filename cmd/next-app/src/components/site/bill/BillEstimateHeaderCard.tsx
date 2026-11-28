'use client';

import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { SectionCard } from '@/components/ui/SectionCard';
import {
    EMPTY_PROJECTION_MESSAGE,
    ESTIMATE_COVERAGE_NOTE,
    formatDaysLeftLabel,
    formatProjectedAmount,
    formatProjectionBasis,
    formatProjectionLabel,
    formatSoFarAmount,
    getDaysLeft,
    getFillFraction,
    INCOMPLETE_HISTORY_MESSAGE,
    isFinalWeek,
} from '@/lib/bill-outlook-presentation';
import type { BillOutlookViewModel } from '@/lib/bill-outlook-service';

interface BillEstimateHeaderCardProps {
    model: BillOutlookViewModel;
}

function BillFillBar({ fraction }: { fraction: number }) {
    const clampedPct = Math.round(Math.min(Math.max(fraction, 0), 1) * 1000) / 10;
    return (
        <div
            className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
            aria-hidden="true"
        >
            <div
                className="h-full rounded-full bg-slate-900 transition-all duration-300 dark:bg-slate-100"
                style={{ width: `${clampedPct}%` }}
            />
        </div>
    );
}

export function BillEstimateHeaderCard({ model }: BillEstimateHeaderCardProps) {
    const [showInfo, setShowInfo] = useState(false);

    const lastProjected = model.isCompleteHistory && model.projectedPoints.length > 0
        ? model.projectedPoints[model.projectedPoints.length - 1]
        : null;
    const fillFraction = lastProjected
        ? getFillFraction(model.estimatedCostSoFar, lastProjected.estimatedCost)
        : null;
    const daysLeft = getDaysLeft(model.now, model.cycleEnd, model.timeZone);
    const finalWeek = isFinalWeek(daysLeft);
    const projectionLabel = lastProjected
        ? formatProjectionLabel(lastProjected.date, model.cycleEnd, model.timeZone)
        : null;
    const projectedAmount = lastProjected
        ? formatProjectedAmount(lastProjected.estimatedCost, model.currency)
        : null;

    return (
        <SectionCard>
            <div className="space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-4">
                    <div>
                        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            So far
                        </p>
                        <p className="text-3xl font-bold tracking-tight text-slate-900 tabular-nums dark:text-slate-100">
                            {formatSoFarAmount(model.estimatedCostSoFar, model.currency)}
                        </p>
                    </div>

                    {projectionLabel && projectedAmount ? (
                        <div className="text-right">
                            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                                {projectionLabel}
                            </p>
                            <p className="text-xl font-bold tracking-tight text-slate-900 tabular-nums dark:text-slate-100">
                                {projectedAmount}
                            </p>
                        </div>
                    ) : null}
                </div>

                {fillFraction !== null ? <BillFillBar fraction={fillFraction} /> : null}

                <div className="flex flex-wrap items-center justify-between gap-2">
                    <button tabIndex={0}
                        type="button"
                        aria-expanded={showInfo}
                        onClick={() => setShowInfo((prev) => !prev)}
                        className="text-xs font-medium text-slate-600 underline-offset-2 hover:underline dark:text-slate-300"
                    >
                        About this estimate
                    </button>

                    {daysLeft !== null ? (
                        <Badge variant={finalWeek ? 'warning' : 'default'}>
                            {formatDaysLeftLabel(daysLeft)}
                        </Badge>
                    ) : null}
                </div>

                {showInfo ? (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 space-y-1 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-300">
                        <p>{formatProjectionBasis(model.usesSolar, model.usesHistory)}</p>
                        <p>{ESTIMATE_COVERAGE_NOTE}</p>
                    </div>
                ) : null}

                {!model.isCompleteHistory ? (
                    <Alert variant="warning">
                        <AlertDescription>{INCOMPLETE_HISTORY_MESSAGE}</AlertDescription>
                    </Alert>
                ) : model.projectedPoints.length === 0 ? (
                    <Alert variant="info">
                        <AlertDescription>{EMPTY_PROJECTION_MESSAGE}</AlertDescription>
                    </Alert>
                ) : null}
            </div>
        </SectionCard>
    );
}
