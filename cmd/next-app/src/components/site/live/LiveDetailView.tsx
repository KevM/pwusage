import { Suspense } from 'react';
import { SectionCard } from '@/components/ui/SectionCard';
import type { EnergyData } from '@/lib/db-types';
import type { LoadTimingView } from '@/lib/load-timing';
import type { TodayPeriodUsage } from '@/lib/site-store/derive';
import type { TodayTotals } from '@/lib/today-totals';
import { DailyTotalsRow } from './DailyTotalsRow';
import { DailyByPeriodTable } from './DailyByPeriodTable';
import { PeriodCardRow } from './PeriodCardRow';
import { TodayEnergyChart, type TodayEnergyChartProps } from './TodayEnergyChart';
import { BatteryHoldCard } from './BatteryHoldCard';
import { SankeyCard } from './SankeyCard';
import { buildLoadAffordanceNow } from '@/lib/load-affordance-now';

export interface LiveDetailViewProps {
    siteId: string;
    siteName: string;
    siteTimezone: string;
    batterySoC: number | null;
    batteryPower: number;
    solarPower: number;
    gridPower: number;
    loadPower: number;
    today: TodayPeriodUsage[];
    todayPricingUnavailable?: boolean;
    cyclePricingUnavailable?: boolean;
    waitingForTodayReading?: boolean;
    todayTotals: TodayTotals;
    todayChartRows: EnergyData[];
    todayStart: Date;
    /** Next site midnight; with `solarForecast` it lets the Today chart draw the forecast. */
    todayEnd?: Date;
    now: Date;
    hasTariff: boolean;
    loadTiming: LoadTimingView | null;
    batteryHold: { mode: 'auto' | 'timer'; target_reserve: number; original_reserve: number; created_at: string; safety_expires_at: string } | null;
    batteryNotice: { current: number } | null;
    sankeySnapshotSvg: string | null;
    sankeyCumulativeSvg: string | null;
    solarForecast?: TodayEnergyChartProps['solarForecast'];
}

export function LiveDetailView({
    siteId, siteName, siteTimezone,
    batterySoC, batteryPower,
    solarPower, gridPower, loadPower,
    today, todayTotals, todayPricingUnavailable, cyclePricingUnavailable, waitingForTodayReading,
    todayChartRows, todayStart, todayEnd, now,
    hasTariff,
    loadTiming,
    batteryHold,
    batteryNotice,
    sankeySnapshotSvg,
    sankeyCumulativeSvg,
    solarForecast
}: LiveDetailViewProps) {

    const affordance = buildLoadAffordanceNow(loadTiming);

    return (
        <div className="space-y-6">
            <SectionCard title="Today so far" density="compact" bodyClassName="space-y-4">
                <DailyTotalsRow
                    totals={todayTotals}
                    soc={batterySoC}
                    batteryPower={batteryPower}
                    affordance={affordance}
                />
                {waitingForTodayReading
                    ? <p role="status" className="text-sm text-gray-500 dark:text-gray-400">Waiting for today’s first reading.</p>
                    : todayPricingUnavailable
                        ? <p role="status" className="text-sm text-gray-500 dark:text-gray-400">Pricing is unavailable for part of today. Energy totals and charts remain available.</p>
                        : <DailyByPeriodTable today={today} />}
            </SectionCard>

            <SectionCard title={`${siteName} · Today`} density="compact">
                <TodayEnergyChart
                    rows={todayChartRows}
                    todayStart={todayStart}
                    now={now}
                    dayEnd={todayEnd}
                    solarForecast={solarForecast}
                    timezone={siteTimezone}
                    currentPower={{
                        solar: solarPower,
                        grid: gridPower,
                        load: loadPower,
                        battery: batteryPower
                    }}
                />
            </SectionCard>

            <SectionCard title="Smart Shift this cycle" density="compact" bodyClassName="space-y-3">
                {cyclePricingUnavailable ? <p role="status" className="text-sm text-gray-500 dark:text-gray-400">Pricing is incomplete for this billing cycle, so Smart Shift is unavailable until it’s filled in.</p> : <PeriodCardRow
                    siteId={siteId}
                    hasTariff={hasTariff}
                    loadTiming={loadTiming}
                />}
            </SectionCard>

            {sankeySnapshotSvg && sankeyCumulativeSvg && (
                <SankeyCard snapshotSvg={sankeySnapshotSvg} cumulativeSvg={sankeyCumulativeSvg} />
            )}

            <Suspense fallback={
                <SectionCard title="Battery Saver" density="compact">
                    <p className="text-sm text-gray-500 dark:text-gray-400">Loading Battery Saver…</p>
                </SectionCard>
            }>
                <BatteryHoldCard
                    siteId={siteId}
                    soc={batterySoC}
                    hasTariff={hasTariff}
                    initialHold={batteryHold}
                    initialNotice={batteryNotice}
                />
            </Suspense>
        </div>
    );
}
