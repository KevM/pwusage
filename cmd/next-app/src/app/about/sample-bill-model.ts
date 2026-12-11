import type { BillOutlookBucket, BillOutlookPoint } from '@/lib/bill-outlook-history';
import type { BillOutlookViewModel } from '@/lib/bill-outlook-service';

const TIME_ZONE = 'America/Chicago';
const TARIFF = 'Sample rate plan';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Rates match the example on the About page. */
const PERIODS = [
    { periodName: 'PEAK', buyRate: 0.31, sellRate: 0.055 },
    { periodName: 'OFF_PEAK', buyRate: 0.106, sellRate: 0.055 },
] as const;

/**
 * Daily net grid kWh `[Peak, Off-Peak]` from five weeks of a real home with solar and a Powerwall,
 * scaled and rounded so it identifies no one. Starts on a Sunday; weekends are all Off-Peak.
 * Negative is a net export.
 */
const REAL_DAYS: readonly (readonly [number, number])[] = [
    [0.0, 11.5], [-3.1, 8.0], [0.9, 14.8], [-4.4, 16.7], [21.5, 11.3], [-4.1, 16.7], [0.0, 27.4],
    [0.0, 10.1], [12.4, 7.5], [-14.0, 13.7], [0.2, 35.9], [-7.7, 13.0], [-5.0, 8.6], [0.0, 28.1],
    [0.0, 47.4], [0.4, 55.0], [-9.5, 15.3], [-9.5, 9.4], [-8.7, 10.0], [12.0, 10.6], [0.0, 8.0],
    [0.0, 18.7], [-3.4, 12.8], [7.4, 27.0], [-6.7, 12.6], [0.0, 14.6], [-2.4, 10.5], [0.0, 8.3],
    [0.0, 20.3], [39.2, 24.3], [-2.8, 14.4], [-7.6, 39.3], [-4.0, 20.6], [2.8, 16.5], [0.0, 58.0],
];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

function weekdayIndex(date: Date): number {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, weekday: 'short' }).format(date);
    return WEEKDAYS.indexOf(name);
}

function pointAt(date: Date, totals: readonly number[]): BillOutlookPoint {
    const buckets: BillOutlookBucket[] = PERIODS.map((period, i) => ({
        tariffName: TARIFF,
        periodName: period.periodName,
        netGridKwh: totals[i],
        buyRate: period.buyRate,
        sellRate: period.sellRate,
    }));
    return {
        date: date.toISOString(),
        buckets,
        complete: true,
        estimatedCost: buckets.reduce((sum, b) => sum + costOf(b.netGridKwh, b.buyRate, b.sellRate), 0),
        periods: buckets.map(({ tariffName, periodName, netGridKwh }) => ({ tariffName, periodName, netGridKwh })),
    };
}

/** Sample current-cycle bill for the About page, built around `now` so it never shows a stale month. */
export function buildSampleBillModel(now: Date): BillOutlookViewModel {
    const { start, end } = cycleBounds(now);
    // Start the real days on the cycle's weekday so weekends land on weekends.
    const offset = weekdayIndex(new Date(start.getTime() + 12 * 60 * 60 * 1000));
    const dayOf = (i: number) => REAL_DAYS[(offset + i) % REAL_DAYS.length];

    const elapsedDays = (now.getTime() - start.getTime()) / DAY_MS;
    const fullDays = Math.floor(elapsedDays);
    const totals = PERIODS.map(() => 0);
    const recordedPoints: BillOutlookPoint[] = [];
    for (let i = 0; i < fullDays; i++) {
        dayOf(i).forEach((kwh, p) => (totals[p] += kwh));
        recordedPoints.push(pointAt(new Date(start.getTime() + (i + 1) * DAY_MS), totals));
    }
    const fraction = elapsedDays - fullDays;
    dayOf(fullDays).forEach((kwh, p) => (totals[p] += kwh * fraction));
    const current = pointAt(now, totals);
    recordedPoints.push(current);

    // Project the rest of the cycle from the average day so far, as an estimate would. Before a
    // full day has passed there is no "so far" yet, so use the average real day instead.
    const perDay =
        elapsedDays >= 1
            ? totals.map((total) => total / elapsedDays)
            : PERIODS.map((_, p) => REAL_DAYS.reduce((sum, day) => sum + day[p], 0) / REAL_DAYS.length);
    const projectedPoints: BillOutlookPoint[] = [current];
    for (let t = start.getTime() + (fullDays + 1) * DAY_MS; t <= end.getTime(); t += DAY_MS) {
        const days = (t - now.getTime()) / DAY_MS;
        projectedPoints.push(pointAt(new Date(t), totals.map((total, p) => total + perDay[p] * days)));
    }
    if (projectedPoints[projectedPoints.length - 1].date !== end.toISOString()) {
        const days = (end.getTime() - now.getTime()) / DAY_MS;
        projectedPoints.push(pointAt(end, totals.map((total, p) => total + perDay[p] * days)));
    }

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
        projectedPoints,
        usesSolar: true,
        usesHistory: true,
        bestShift: null,
        isCompleteHistory: true,
        isIncompleteAttribution: false,
        solarAttribution: null,
    };
}
