import { formatSmartShiftCurrency } from '../smart-shift-presentation';
import type { PlannedChargeSessionDTO, VehicleChargePlanDTO } from './charge-planner';
import type { EvCalendarBillSummaryDTO } from './ev-calendar-forecast-service';
import type { DetectedEvChargePrompt } from './ev-charge-detection';

// Calm, benefit-first user-facing strings for the calendar EV charging forecast,
// following docs/voice-and-terms.md (per-charge and per-day totals only).

function formatWhenInZone(iso: string, nowIso: string, timeZone: string): string {
    const targetMs = Date.parse(iso);
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(targetMs)) return '';
    const dateFmt = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    });
    const targetDay = dateFmt.format(new Date(targetMs));
    const nowDay = Number.isFinite(nowMs) ? dateFmt.format(new Date(nowMs)) : '';
    const timeStr = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
    }).format(new Date(targetMs));

    if (targetDay === nowDay) {
        const hour = Number(new Intl.DateTimeFormat('en-US', {
            timeZone,
            hour: 'numeric',
            hour12: false,
        }).format(new Date(targetMs)));
        return hour >= 18 ? `tonight at ${timeStr}` : `today at ${timeStr}`;
    }
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(targetMs));
    return `${weekday} at ${timeStr}`;
}

function formatDayShort(ymd: string, timeZone: string): string {
    const [year, month, day] = ymd.split('-').map(Number);
    if (!year || !month || !day) return ymd;
    const noonUtc = Date.UTC(year, month - 1, day, 19, 0, 0);
    return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(noonUtc));
}

export function formatCharge1Summary(
    charge: PlannedChargeSessionDTO,
    nowIso: string,
    timeZone: string,
    currencyCode: string,
): string {
    const kwh = Math.round(charge.wallKwh);
    const when = formatWhenInZone(charge.startAt, nowIso, timeZone);
    const throughDay = formatDayShort(charge.coveredThroughDate, timeZone);
    const base = `Charge about ${kwh} kWh ${when} (${charge.periodName}) to cover through ${throughDay}`;
    if (charge.estimatedSavings >= 0.25) {
        return `${base} · Save about ${formatSmartShiftCurrency(charge.estimatedSavings, currencyCode)}`;
    }
    return base;
}

export function formatCharge2Summary(
    charge: PlannedChargeSessionDTO,
    nowIso: string,
    timeZone: string,
): string {
    const kwh = Math.round(charge.wallKwh);
    const when = formatWhenInZone(charge.startAt, nowIso, timeZone);
    const throughDay = formatDayShort(charge.coveredThroughDate, timeZone);
    return `Next charge planned ${when} (about ${kwh} kWh, ${charge.periodName}) to cover through ${throughDay}`;
}

export function formatEstimatedBatterySummary(
    vehicleName: string,
    plan: Pick<VehicleChargePlanDTO, 'estimatedSoc' | 'targetStateOfCharge'>,
): string {
    const prefix = plan.estimatedSoc.confidence === 'estimated' ? 'est. ' : '';
    return `${vehicleName} · ${prefix}${Math.round(plan.estimatedSoc.socPct)}% → ${Math.round(plan.targetStateOfCharge)}%`;
}

export function formatDetectedChargeBanner(prompt: DetectedEvChargePrompt): string {
    return `Detected an estimated ${Math.round(prompt.addedWallKwh)} kWh charge — update ${prompt.vehicleName} to ${Math.round(prompt.estimatedSocPct)}%?`;
}

export function formatBillPlannedEvHeadline(summary: EvCalendarBillSummaryDTO): string {
    const kwh = Math.round(summary.totalPlannedWallKwh);
    const cost = formatSmartShiftCurrency(summary.totalEstimatedCost, summary.currencyCode);
    return `Next planned charges: about ${kwh} kWh · est. ${cost}`;
}

export function formatBillPlannedEvFunding(summary: EvCalendarBillSummaryDTO): string {
    const cushion = Math.round(summary.totalExportCushionKwh);
    const grid = Math.round(summary.totalGridKwh);
    if (cushion > 0 && grid > 0) {
        return `About ${cushion} kWh from your export cushion · about ${grid} kWh at the grid rate.`;
    }
    if (cushion > 0) {
        return 'Your export cushion covers these planned charges.';
    }
    return 'No export cushion here yet · priced at the grid rate.';
}
