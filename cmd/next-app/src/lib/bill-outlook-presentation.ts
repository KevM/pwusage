import type { BillOutlookPoint } from './bill-outlook-history';
import type { BillOutlookViewModel } from './bill-outlook-service';
import type { BillOutlookPeriodDTO } from './bill-outlook-wasm';
import { formatTouName } from './format-utils';
import type { MobileBillPeriod } from './mobile-dashboard-contract';

const SAVINGS_WINDOW_DAYS = 7;
const MINIMUM_SAVINGS_AMOUNT = 0.25;
const STALE_ENERGY_THRESHOLD_MS = 15 * 60 * 1000;

export const ESTIMATE_COVERAGE_NOTE = 'Estimates cover energy charges and credits.';
export const INCOMPLETE_HISTORY_MESSAGE =
    'Some recorded energy is missing. A full-cycle forecast is unavailable.';
export const EMPTY_PROJECTION_MESSAGE =
    'Forecast unavailable. Showing recorded energy with its original calculation time.';

export interface BillSavingsPresentation {
    rowHeadline: string;
    expandedHeadline: string;
    flowCopy: string;
    ctaLabel: string;
    ctaHref: string;
    ctaCaption: string;
}

export interface ObservedThroughPresentation {
    label: string;
    isStale: boolean;
}

export function formatCurrencyExact(
    amount: number,
    currency: string,
    locale = 'en-US',
): string {
    return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    }).format(amount);
}

export function formatSoFarAmount(
    estimatedCost: number | null,
    currency: string,
    locale = 'en-US',
): string {
    if (estimatedCost === null || !Number.isFinite(estimatedCost)) {
        return 'Unavailable';
    }
    return formatCurrencyExact(estimatedCost, currency, locale);
}

export function formatProjectionLabel(
    projectedEndIso: string,
    cycleEndIso: string,
    timeZone: string,
    locale = 'en-US',
): string {
    const projectedEndMs = Date.parse(projectedEndIso);
    const cycleEndMs = Date.parse(cycleEndIso);
    if (Number.isFinite(projectedEndMs) && Number.isFinite(cycleEndMs) && projectedEndMs === cycleEndMs) {
        return 'By cycle end';
    }
    const formatted = new Intl.DateTimeFormat(locale, {
        timeZone,
        month: 'short',
        day: 'numeric',
    }).format(new Date(projectedEndMs));
    return `By ${formatted}`;
}

export function formatProjectedAmount(
    cost: number,
    currency: string,
    locale = 'en-US',
): string {
    const rounded = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
    }).format(cost);
    return `about ${rounded}`;
}

/**
 * How far the progress bar fills, or `null` when a credit or a falling bill
 * means a bar would mislead.
 */
export function getFillFraction(soFar: number | null, projected: number | null): number | null {
    if (soFar === null || projected === null) return null;
    if (!Number.isFinite(soFar) || !Number.isFinite(projected)) return null;
    if (projected <= 0 || soFar < 0 || soFar > projected) return null;
    return soFar / projected;
}

function localDateEpochDays(date: Date, timeZone: string): number | null {
    try {
        const ymd = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).format(date);
        const [year, month, day] = ymd.split('-').map(Number);
        if (!year || !month || !day) return null;
        return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
    } catch {
        return null;
    }
}

export function getDaysLeft(
    now: Date | string,
    cycleEnd: Date | string,
    timeZone: string,
): number | null {
    const nowDate = typeof now === 'string' ? new Date(now) : now;
    const endDate = typeof cycleEnd === 'string' ? new Date(cycleEnd) : cycleEnd;
    if (!Number.isFinite(nowDate.getTime()) || !Number.isFinite(endDate.getTime())) {
        return null;
    }
    if (endDate.getTime() <= nowDate.getTime()) {
        return null;
    }
    const nowDay = localDateEpochDays(nowDate, timeZone);
    const endDay = localDateEpochDays(endDate, timeZone);
    if (nowDay === null || endDay === null) {
        return null;
    }
    return endDay - nowDay;
}

export function formatDaysLeftLabel(days: number): string {
    if (days === 0) return 'Ends today';
    return `${days} ${days === 1 ? 'day' : 'days'} left`;
}

export function isFinalWeek(daysLeft: number | null): boolean {
    return daysLeft !== null && daysLeft <= SAVINGS_WINDOW_DAYS;
}

export function formatProjectionBasis(usesSolar: boolean, usesHistory: boolean): string {
    if (!usesSolar) {
        return 'Based on your recent grid history.';
    }
    return usesHistory
        ? 'Based on the solar forecast and typical home use, with recent grid history where the forecast ends.'
        : 'Based on the solar forecast and typical home use.';
}

export function formatBalanceLabel(netGridKwh: number): string {
    if (Math.abs(netGridKwh) < 0.05) {
        return 'Even';
    }
    const label = netGridKwh < 0 ? 'Export cushion' : 'Import gap';
    return `${label} · ${Math.abs(netGridKwh).toFixed(1)} kWh`;
}

export function formatKwhRate(rate: number, currency: string, locale = 'en-US'): string {
    const formatted = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
    }).format(rate);
    return `${formatted}/kWh`;
}

export function buildBillSavingsPresentation(
    model: BillOutlookViewModel,
    daysLeft: number | null,
    locale = 'en-US',
): BillSavingsPresentation | null {
    if (!isFinalWeek(daysLeft)) return null;
    if (model.projectedPoints.length === 0) return null;

    const lastProjected = model.projectedPoints[model.projectedPoints.length - 1];
    if (Date.parse(lastProjected.date) !== Date.parse(model.cycleEnd)) return null;

    const shift = model.bestShift;
    if (!shift || shift.savings < MINIMUM_SAVINGS_AMOUNT) return null;

    const gapTitle = formatTouName(shift.gap.periodName);
    const cushionTitle = formatTouName(shift.cushion.periodName);
    const savingsText = formatCurrencyExact(shift.savings, model.currency, locale);
    const energyText = `${shift.energyKwh.toFixed(1)} kWh`;
    const buyRateText = formatKwhRate(shift.gap.buyRate, model.currency, locale);
    const sellRateText = formatKwhRate(Math.abs(shift.cushion.sellRate), model.currency, locale);

    return {
        rowHeadline: `Could save about ${savingsText} by cycle end`,
        expandedHeadline: `Run heavy energy use in ${cushionTitle}`,
        flowCopy:
            `Moving about ${energyText} of use from ${gapTitle}, where you pay ${buyRateText}, ` +
            `to ${cushionTitle}, where you'd only earn ${sellRateText}.`,
        ctaLabel: 'Time a Job in Smart Shift',
        ctaHref: `/site/${model.siteId}?view=smart-shift`,
        ctaCaption: 'Smart Shift finds the cheapest start for one job.',
    };
}

export function formatCycleSubtitle(
    siteName: string,
    cycleStartIso: string,
    cycleEndIso: string,
    timeZone: string,
    locale = 'en-US',
): string {
    const formatter = new Intl.DateTimeFormat(locale, {
        timeZone,
        month: 'short',
        day: 'numeric',
    });
    const startLabel = formatter.format(new Date(cycleStartIso));
    const endLabel = formatter.format(new Date(cycleEndIso));
    return `${siteName} · Billing cycle ${startLabel}–${endLabel}`;
}

export function formatObservedThrough(
    observedThroughIso: string,
    timeZone: string,
    nowIso: string,
    locale = 'en-US',
): ObservedThroughPresentation {
    const observedMs = Date.parse(observedThroughIso);
    const nowMs = Date.parse(nowIso);
    const formatted = new Intl.DateTimeFormat(locale, {
        timeZone,
        dateStyle: 'short',
        timeStyle: 'short',
    }).format(new Date(observedMs));
    return {
        label: `Energy through ${formatted}`,
        isStale: Number.isFinite(nowMs) && Number.isFinite(observedMs) && nowMs - observedMs > STALE_ENERGY_THRESHOLD_MS,
    };
}

export function formatOutlookDateShort(
    isoDate: string,
    timeZone: string,
    locale = 'en-US',
): string {
    return new Intl.DateTimeFormat(locale, {
        timeZone,
        dateStyle: 'short',
    }).format(new Date(isoDate));
}

export function selectNearestOutlookPoint(
    points: BillOutlookPoint[],
    targetIso: string | null,
): BillOutlookPoint | null {
    if (!targetIso || points.length === 0) return null;
    const targetMs = Date.parse(targetIso);
    if (!Number.isFinite(targetMs)) return null;
    let best = points[0];
    let bestDiff = Math.abs(Date.parse(best.date) - targetMs);
    for (let i = 1; i < points.length; i += 1) {
        const diff = Math.abs(Date.parse(points[i].date) - targetMs);
        if (diff < bestDiff) {
            best = points[i];
            bestDiff = diff;
        }
    }
    return best;
}

export function getLaneSummary(
    tariffName: string,
    periodName: string,
    totals: MobileBillPeriod[],
    selectedPeriods: BillOutlookPeriodDTO[] | null,
): string | null {
    if (selectedPeriods) {
        const match = selectedPeriods.find(
            (item) => item.tariffName === tariffName && item.periodName === periodName,
        );
        return formatBalanceLabel(match?.netGridKwh ?? 0);
    }
    const total = totals.find(
        (item) => item.tariffName === tariffName && item.periodName === periodName,
    );
    return total ? formatBalanceLabel(total.netGridKwh) : null;
}
