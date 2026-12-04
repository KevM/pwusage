import type { BillOutlookHistory } from './bill-outlook-history';
import type { LoadTimingTimelineSegment } from './load-timing-timeline';
import type { EnergySiteLiveStatus } from './tesla-client';
import type { LoadTimingView } from './load-timing';
import type { ReattributionStatusDTO } from './tariff-contract';

export const MOBILE_DASHBOARD_CONTRACT_VERSION = 1;
export const MOBILE_SOC_MAX_AGE_MS = 2 * 60 * 60 * 1000;

export type MobileHistoryRefreshStatus = 'changed' | 'current' | 'awaiting-data' | 'overdue' | 'pending' | 'failed' | 'throttled';

export interface MobileCurrentBill {
    /** Older clients already render null estimatedCost as unavailable. */
    status?: 'complete' | 'incomplete-attribution';
    estimatedCost: number | null;
    currency: string;
    cycleStart: string;
    cycleEnd: string;
    periods: MobileBillPeriod[];
}

export interface MobileBillPeriod {
    tariffName: string;
    periodName: string;
    netGridKwh: number;
    cost: number;
}

export interface MobileBillOutlook extends BillOutlookHistory {
    tariffTimeline: (LoadTimingTimelineSegment & { periodName: string })[];
}

export interface MobileBillSummary {
    version: number;
    revision?: string;
    site: { id: string; name: string; timezone: string };
    currentBill: MobileCurrentBill;
    outlook?: MobileBillOutlook | null;
    loadTiming?: (LoadTimingView & { tariffTimeline?: LoadTimingTimelineSegment[] }) | null;
    tariffReattribution?: ReattributionStatusDTO | null;
    sources: { calculatedAt: string; energyDataThrough: string | null };
}

export interface MobileLivePowerInput {
    siteID: string;
    live: Pick<EnergySiteLiveStatus, 'solar_power' | 'load_power' | 'battery_power' | 'grid_power' | 'timestamp'> & { percentage_charged: number | null };
    now: Date;
}

/** `GET /api/site/[id]/power`. The client half is `MobileLivePowerResponse` in `MobileLiveContract.swift`. */
export interface MobileLivePowerContract {
    version: number;
    siteID: string;
    live: { solarPower: number; loadPower: number; batteryPower: number; gridPower: number };
    stateOfCharge: number | null;
    sources: { liveStatusAt: string | null; stateOfChargeAt: string | null };
}

/**
 * Fast foreground path: no energy history, tariff calculation or database SoC fallback.
 * A charge reading is kept only while its source is between 0 and `MOBILE_SOC_MAX_AGE_MS` old
 * (inclusive); `MobileLivePowerResponse.validatedStateOfCharge` applies the same rule on iOS.
 */
export function buildMobileLivePowerContract(input: MobileLivePowerInput): MobileLivePowerContract {
    const sourceTimestamp = new Date(input.live.timestamp);
    const sourceValid = Number.isFinite(sourceTimestamp.getTime());
    const liveStatusAgeMs = sourceValid
        ? input.now.getTime() - sourceTimestamp.getTime()
        : Number.POSITIVE_INFINITY;
    const charge = input.live.percentage_charged;
    const useLiveSoc = typeof charge === 'number' && Number.isFinite(charge) && charge >= 0 && charge <= 100
        && liveStatusAgeMs >= 0 && liveStatusAgeMs <= MOBILE_SOC_MAX_AGE_MS;

    return {
        version: MOBILE_DASHBOARD_CONTRACT_VERSION,
        siteID: input.siteID,
        live: {
            solarPower: input.live.solar_power,
            loadPower: input.live.load_power,
            batteryPower: input.live.battery_power,
            gridPower: input.live.grid_power,
        },
        stateOfCharge: useLiveSoc ? charge : null,
        sources: {
            liveStatusAt: sourceValid ? sourceTimestamp.toISOString() : null,
            stateOfChargeAt: useLiveSoc ? sourceTimestamp.toISOString() : null,
        },
    };
}
