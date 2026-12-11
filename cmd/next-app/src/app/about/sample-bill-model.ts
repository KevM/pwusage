import type { BillOutlookBucket, BillOutlookPoint } from '@/lib/bill-outlook-history';
import type { BillOutlookViewModel } from '@/lib/bill-outlook-service';

const TIME_ZONE = 'America/Chicago';
const TARIFF = 'Sample rate plan';
const DAY_MS = 24 * 60 * 60 * 1000;

/** A typical day for a home with solar and a Powerwall: the battery covers most of Peak,
 * extra solar is exported Off-Peak, and the car charges overnight. */
const DAILY: { periodName: string; netGridKwh: number; buyRate: number; sellRate: number }[] = [
    { periodName: 'PEAK', netGridKwh: 0.6, buyRate: 0.31, sellRate: 0.055 },
    { periodName: 'OFF_PEAK', netGridKwh: -2.0, buyRate: 0.106, sellRate: 0.055 },
    { periodName: 'SUPER_OFF_PEAK', netGridKwh: 9.0, buyRate: 0.08, sellRate: 0.055 },
];

function costOf(netGridKwh: number, buyRate: number, sellRate: number): number {
    return netGridKwh >= 0 ? netGridKwh * buyRate : netGridKwh * sellRate;
}

/** UTC instant of local midnight on the first of `now`'s month (and the next), in TIME_ZONE. */
function cycleBounds(now: Date): { start: Date; end: Date } {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, year: 'numeric', month: 'numeric' })
        .formatToParts(now);
    const year = Number(parts.find((p) => p.type === 'year')?.value);
    const month = Number(parts.find((p) => p.type === 'month')?.value) - 1;
    return { start: localMidnight(year, month), end: localMidnight(year, month + 1) };
}

function localMidnight(year: number, month: number): Date {
    const guess = new Date(Date.UTC(year, month, 1));
    const local = new Date(guess.toLocaleString('en-US', { timeZone: TIME_ZONE }));
    const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
    return new Date(guess.getTime() + (utc.getTime() - local.getTime()));
}

function pointAt(date: Date, days: number): BillOutlookPoint {
    const buckets: BillOutlookBucket[] = DAILY.map((d) => ({
        tariffName: TARIFF,
        periodName: d.periodName,
        netGridKwh: d.netGridKwh * days,
        buyRate: d.buyRate,
        sellRate: d.sellRate,
    }));
    return {
        date: date.toISOString(),
        buckets,
        complete: true,
        estimatedCost: buckets.reduce((sum, b) => sum + costOf(b.netGridKwh, b.buyRate, b.sellRate), 0),
        periods: buckets.map(({ tariffName, periodName, netGridKwh }) => ({ tariffName, periodName, netGridKwh })),
    };
}

function pointsBetween(from: Date, to: Date, cycleStart: Date): BillOutlookPoint[] {
    const points: BillOutlookPoint[] = [];
    for (let t = from.getTime(); t < to.getTime(); t += DAY_MS) {
        points.push(pointAt(new Date(t), (t - cycleStart.getTime()) / DAY_MS));
    }
    points.push(pointAt(to, (to.getTime() - cycleStart.getTime()) / DAY_MS));
    return points;
}

/** Sample current-cycle bill for the About page, built around `now` so it never shows a stale month. */
export function buildSampleBillModel(now: Date): BillOutlookViewModel {
    const { start, end } = cycleBounds(now);
    const recordedPoints = pointsBetween(new Date(start.getTime() + DAY_MS), now, start);
    const current = recordedPoints[recordedPoints.length - 1];
    return {
        siteId: 'sample',
        siteName: 'Sample home',
        timeZone: TIME_ZONE,
        currency: 'USD',
        cycleStart: start.toISOString(),
        cycleEnd: end.toISOString(),
        now: now.toISOString(),
        observedThrough: now.toISOString(),
        estimatedCostSoFar: current.estimatedCost,
        periodsSoFar: current.buckets.map((b) => ({
            tariffName: b.tariffName,
            periodName: b.periodName,
            netGridKwh: b.netGridKwh,
            cost: costOf(b.netGridKwh, b.buyRate, b.sellRate),
        })),
        recordedPoints,
        projectedPoints: [current, ...pointsBetween(new Date(now.getTime() + DAY_MS), end, start)],
        usesSolar: true,
        usesHistory: true,
        bestShift: null,
        isCompleteHistory: true,
        isIncompleteAttribution: false,
        solarAttribution: null,
    };
}
