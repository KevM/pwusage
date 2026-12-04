import { formatTouName } from './format-utils';
import type { SiteLoadProfile } from './smart-shift-jobs';
import type { SmartShiftViewModel } from './smart-shift-service';
import type {
    SmartShiftBalanceLaneDTO,
    SmartShiftComparisonDTO,
    SmartShiftEvaluationDTO,
    SmartShiftLoadTimingDTO,
    SmartShiftUnavailableReason,
} from './smart-shift-wasm';

export type SmartShiftChoiceID = 'recommended' | 'now';

export interface SmartShiftChoice {
    id: SmartShiftChoiceID;
    label: string;
    price: string;
    caption: string;
}

export type SmartShiftBadge = 'cheapest' | 'priciest';

export interface SmartShiftBarState {
    runKwh: number;
    totalPosition: number;
    runLabel: string | null;
    total: string;
    badge?: SmartShiftBadge;
    badgeLabel?: string;
    explanation: string;
}

export interface SmartShiftBar {
    periodKey: string;
    name: string;
    rate: string;
    buyRate: number;
    baselinePosition: number;
    recommended: SmartShiftBarState;
    now: SmartShiftBarState;
}

export interface SmartShiftSlot {
    periodKey: string;
    extraKwh: number;
    label: string;
    accessibilityLabel: string;
}

export interface SmartShiftPeriodRow {
    name: string;
    buy: string;
    sell: string;
    balance: string;
}

export interface SmartShiftCostLine {
    period: string;
    detail: string;
    amount: string;
}

export interface SmartShiftCostBreakdown {
    title: string;
    total: string;
    lines: SmartShiftCostLine[];
    notes: string[];
}

export interface BetterJobHint {
    id: string;
    text: string;
}

export interface SmartShiftVerdict {
    title: string;
    subtitle: string;
    isNow: boolean;
    claimsSaving: boolean;
    choices: SmartShiftChoice[];
    chartTitle: string;
    chartSubtitle: string;
    rateBars: SmartShiftBar[];
    slot: SmartShiftSlot | null;
    why: string;
    notes: string[];
    ruledOutNote: string | null;
    costBreakdowns: SmartShiftCostBreakdown[];
    periodRows: SmartShiftPeriodRow[];
    assumptions: string[];
    betterJobHint: BetterJobHint | null;
    projection: 'forecast' | 'history' | 'flat' | null;
}

export type SmartShiftScreenPresentation =
    | { kind: 'no-jobs' }
    | { kind: 'blocked'; message: string }
    | { kind: 'verdict'; verdict: SmartShiftVerdict };

export const SMART_SHIFT_COPY = {
    detailsTitle: 'How this is worked out',
    barHint: 'Tap a bar to see what it means.',
    noForecastNote: "Solar forecasts aren't available for this home, so banks are shown as they stand now.",
    noForecastHistoryNote:
        "Solar forecasts aren't available for this home, so banks follow your last four weeks.",
    unobservedBalanceNote: "Some rate periods have no bank yet, so they're priced at the full rate.",
    staleMessage:
        'Energy observations are older than one hour or have no valid source time, so no recommendation is offered.',
    missingRatePlanMessage: 'Add a Rate Plan so Smart Shift can compare costs.',
    incompleteBalanceMessage: "Some rate periods or bank data are missing, so costs can't be compared.",
    billingCycleMessage:
        "This job would continue beyond the current billing cycle, so its current bank can't be used for the estimate.",
    tooLongMessage: 'This job is longer than the time Smart Shift can compare right now.',
    noEnergyMessage: 'This car is already at its target charge, so no energy is needed right now.',
    cannotCompareMessage: "Smart Shift can't compare start times for this job right now.",
} as const;

const SAFETY_SHORTFALL_KWH = 3;

export function formatSmartShiftCurrency(amount: number, currencyCode: string, locale = 'en-US'): string {
    return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: currencyCode,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    }).format(amount);
}

export function formatSmartShiftRate(rate: number, currencyCode: string, locale = 'en-US'): string {
    const formatted = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: currencyCode,
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
    }).format(rate);
    return `${formatted}/kWh`;
}

export function formatShortDate(epochSec: number, timeZone: string, locale = 'en-US'): string {
    return new Intl.DateTimeFormat(locale, {
        timeZone,
        month: 'short',
        day: 'numeric',
    }).format(new Date(epochSec * 1000));
}

function formatClockTime(epochSec: number, timeZone: string, locale = 'en-US'): string {
    return new Intl.DateTimeFormat(locale, {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
    }).format(new Date(epochSec * 1000));
}

function localDayKey(epochSec: number, timeZone: string): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date(epochSec * 1000));
}

function formatWhen(targetSec: number, nowSec: number, timeZone: string): string {
    const clock = formatClockTime(targetSec, timeZone);
    return localDayKey(targetSec, timeZone) === localDayKey(nowSec, timeZone)
        ? `at ${clock}`
        : `tomorrow at ${clock}`;
}

function capitalized(phrase: string): string {
    if (!phrase) return phrase;
    return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

export function roundedKwh(kwh: number): number {
    if (!Number.isFinite(kwh)) return 0;
    return Math.round(kwh);
}

export function signedKwh(kwh: number): string {
    const value = roundedKwh(kwh);
    if (value > 0) return `+${value}`;
    if (value < 0) return `\u2212${-value}`;
    return '0';
}

export function balanceLabel(kwh: number): string {
    const value = roundedKwh(kwh);
    if (value > 0) return `${value} kWh banked`;
    if (value < 0) return `${-value} kWh owed`;
    return '0 kWh';
}

export function endLabel(kwh: number): string {
    return balanceLabel(kwh);
}

export function periodTitle(key: string, timing: SmartShiftLoadTimingDTO): string {
    const raw = timing.tariffTimeline.find(segment => segment.periodKey === key)?.name ?? key;
    return formatTouName(raw);
}

export function gerund(verb: string): string {
    const lower = verb.toLowerCase();
    const addingIng = (stem: string): string => {
        const last = stem.charAt(stem.length - 1);
        const isUpper = last !== '' && last === last.toUpperCase() && last !== last.toLowerCase();
        return `${stem}${isUpper ? 'ING' : 'ing'}`;
    };
    if (
        lower.endsWith('e') &&
        !lower.endsWith('ee') &&
        !lower.endsWith('ye') &&
        !lower.endsWith('oe') &&
        lower.length > 2
    ) {
        return addingIng(verb.slice(0, -1));
    }
    const vowels = new Set(['a', 'e', 'i', 'o', 'u']);
    if (
        lower.length === 3 &&
        !vowels.has(lower[0]) &&
        vowels.has(lower[1]) &&
        !vowels.has(lower[2]) &&
        !'wxy'.includes(lower[2])
    ) {
        return addingIng(verb + verb.slice(-1));
    }
    return addingIng(verb);
}

function resolveActionVerb(job: SiteLoadProfile): string {
    const explicit = job.actionVerb?.trim();
    if (explicit) return explicit;
    if (job.kind === 'car') return 'Charge';
    if (job.kind === 'appliance') {
        const first = job.name.trim().split(/\s+/)[0] ?? '';
        if (first.toLowerCase() === 'wash' || first.toLowerCase() === 'dry') {
            return first;
        }
    }
    return 'Start';
}

export function getBlockedMessage(
    reason: SmartShiftUnavailableReason | null | undefined,
    job: SiteLoadProfile | null,
    nowSec: number,
    billingCycleEndSec: number,
): string | null {
    if (!reason) return null;
    switch (reason) {
        case 'missingTariff':
            return SMART_SHIFT_COPY.missingRatePlanMessage;
        case 'incompleteBalance':
            return SMART_SHIFT_COPY.incompleteBalanceMessage;
        case 'staleBalance':
            return SMART_SHIFT_COPY.staleMessage;
        case 'noEnergyNeeded':
            return SMART_SHIFT_COPY.noEnergyMessage;
        case 'noFittingRun':
            if (job && nowSec + job.durationHours * 3600 > billingCycleEndSec) {
                return SMART_SHIFT_COPY.billingCycleMessage;
            }
            return SMART_SHIFT_COPY.tooLongMessage;
        case 'invalidInput':
        case 'incompleteCoverage':
        case 'incompleteContext':
            return SMART_SHIFT_COPY.cannotCompareMessage;
    }
}

interface Draw {
    key: string;
    kwh: number;
    fromBank: number;
    bankWithoutRun: number | null;
}

function hoursByPeriod(startSec: number, endSec: number, timing: SmartShiftLoadTimingDTO): Array<{ key: string; hours: number }> {
    const result: Array<{ key: string; hours: number }> = [];
    const sortedSegments = [...timing.tariffTimeline].sort((a, b) => a.start - b.start);
    for (const segment of sortedSegments) {
        if (segment.start < endSec && segment.end > startSec) {
            const overlap = (Math.min(segment.end, endSec) - Math.max(segment.start, startSec)) / 3600;
            const existing = result.find(item => item.key === segment.periodKey);
            if (existing) {
                existing.hours += overlap;
            } else {
                result.push({ key: segment.periodKey, hours: overlap });
            }
        }
    }
    return result;
}

function computeDraws(
    startSec: number,
    endSec: number,
    job: SiteLoadProfile,
    timing: SmartShiftLoadTimingDTO,
    lanes: SmartShiftBalanceLaneDTO[],
    laneEnd: (lane: SmartShiftBalanceLaneDTO) => number,
): Draw[] {
    const hours = (endSec - startSec) / 3600;
    if (hours <= 0 || job.energyKwh <= 0) return [];
    const powerKw = job.energyKwh / hours;
    return hoursByPeriod(startSec, endSec, timing).map(({ key, hours: periodHours }) => {
        const drawn = powerKw * periodHours;
        const lane = lanes.find(l => l.periodKey === key);
        const bank = lane ? laneEnd(lane) + drawn : null;
        return {
            key,
            kwh: drawn,
            fromBank: bank !== null ? Math.min(drawn, Math.max(bank, 0)) : 0,
            bankWithoutRun: bank,
        };
    });
}

function computeClaimsSaving(comparison: SmartShiftComparisonDTO, minorUnit: number): boolean {
    const isNow = comparison.recommendedStart <= comparison.horizonStart;
    if (isNow) return false;
    switch (comparison.safety.kind) {
        case 'nowSafe':
            return true;
        case 'nowUnsafe':
            return comparison.costNow - comparison.recommendedCost > minorUnit;
        case 'noSafeStart':
            return false;
    }
}

export function buildBetterJobHint(
    selectedId: string,
    jobs: SiteLoadProfile[],
    evaluations: SmartShiftEvaluationDTO[],
    minorUnit: number,
    currencyCode: string,
): BetterJobHint | null {
    const savingsById = new Map<string, number>();
    for (const evaluation of evaluations) {
        if (evaluation.comparison && computeClaimsSaving(evaluation.comparison, minorUnit)) {
            savingsById.set(evaluation.profileId, evaluation.comparison.savings);
        } else {
            savingsById.set(evaluation.profileId, 0);
        }
    }

    const selectedSavings = savingsById.get(selectedId) ?? 0;
    let bestJob: SiteLoadProfile | null = null;
    let bestSavings = -Infinity;

    for (const job of jobs) {
        if (job.id === selectedId) continue;
        const savings = savingsById.get(job.id) ?? 0;
        if (Number.isFinite(savings) && savings > bestSavings) {
            bestSavings = savings;
            bestJob = job;
        }
    }

    if (!bestJob || bestSavings <= minorUnit || bestSavings - selectedSavings <= minorUnit) {
        return null;
    }
    return {
        id: bestJob.id,
        text: `${bestJob.name}: save about ${formatSmartShiftCurrency(bestSavings, currencyCode)} by waiting`,
    };
}

export function buildPeriodRows(
    timing: SmartShiftLoadTimingDTO,
    currencyCode: string,
): SmartShiftPeriodRow[] {
    const order: string[] = [];
    for (const segment of [...timing.tariffTimeline].sort((a, b) => a.start - b.start)) {
        if (!order.includes(segment.periodKey)) {
            order.push(segment.periodKey);
        }
    }
    const ordered = timing.pricingPeriods
        .map((period, index) => ({ period, index }))
        .sort((a, b) => {
            const idxA = order.indexOf(a.period.name);
            const idxB = order.indexOf(b.period.name);
            const rankA = idxA === -1 ? order.length + a.index : idxA;
            const rankB = idxB === -1 ? order.length + b.index : idxB;
            return rankA - rankB;
        });

    return ordered.map(({ period }) => ({
        name: periodTitle(period.name, timing),
        buy: formatSmartShiftRate(period.buyRate, currencyCode),
        sell: formatSmartShiftRate(period.sellRate, currencyCode),
        balance: timing.hasCycleData ? balanceLabel(period.cycleNetExportKwh) : 'No bank yet',
    }));
}

export function buildSmartShiftPresentation(
    model: SmartShiftViewModel,
    options?: { jobId?: string },
): SmartShiftScreenPresentation {
    if (model.state === 'no-jobs' || model.jobs.length === 0) {
        return { kind: 'no-jobs' };
    }

    const job =
        (options?.jobId ? model.jobs.find(j => j.id === options.jobId) : undefined) ??
        (model.selectedJobId ? model.jobs.find(j => j.id === model.selectedJobId) : undefined) ??
        model.jobs[0];

    if (model.state === 'unavailable' || !model.timing) {
        const message =
            getBlockedMessage(model.unavailableReason, job, model.nowSec, model.billingCycleEndSec) ??
            SMART_SHIFT_COPY.cannotCompareMessage;
        return { kind: 'blocked', message };
    }

    const evaluation = model.evaluations.find(e => e.profileId === job.id);
    if (!evaluation) {
        return { kind: 'blocked', message: SMART_SHIFT_COPY.cannotCompareMessage };
    }

    const blocked = getBlockedMessage(
        evaluation.unavailableReason,
        job,
        model.nowSec,
        model.billingCycleEndSec,
    );
    if (blocked) {
        return { kind: 'blocked', message: blocked };
    }

    const comparison = evaluation.comparison;
    if (!comparison) {
        return { kind: 'blocked', message: SMART_SHIFT_COPY.cannotCompareMessage };
    }

    const timing = model.timing;
    const { nowSec, billingCycleEndSec, currencyCode, minorUnit } = model;
    const timeZone = model.site.timezone;
    const isNow = comparison.recommendedStart <= comparison.horizonStart;
    const claimsSaving = computeClaimsSaving(comparison, minorUnit);
    const verb = resolveActionVerb(job);
    const nowLabel = `${verb} now`;

    const money = (amount: number) => formatSmartShiftCurrency(amount, currencyCode);
    const nameOf = (key: string) => periodTitle(key, timing);
    const rateValue = (key: string, sell: boolean): number | null => {
        const seg = timing.tariffTimeline.find(s => s.periodKey === key);
        if (seg) return sell ? seg.sellRate : seg.buyRate;
        const p = timing.pricingPeriods.find(item => item.name === key);
        return p ? (sell ? p.sellRate : p.buyRate) : null;
    };
    const rateText = (key: string, sell: boolean) => {
        const val = rateValue(key, sell);
        return val === null ? '—' : formatSmartShiftRate(val, currencyCode);
    };
    const startKwh = (key: string): number | null =>
        comparison.lanes.find(l => l.periodKey === key)?.startKwh ?? null;

    const bankPhrase = (key: string): string => {
        const kwh = startKwh(key) ?? 0;
        return roundedKwh(kwh) > 0 ? `have ${roundedKwh(kwh)} kWh banked` : 'have no bank';
    };

    const runDuration = comparison.recommendedEnd - comparison.recommendedStart;
    const nowDraws = computeDraws(
        nowSec,
        nowSec + runDuration,
        job,
        timing,
        comparison.lanes,
        lane => lane.projectedAfterStartNowKwh,
    );
    const laterDraws = computeDraws(
        comparison.recommendedStart,
        comparison.recommendedEnd,
        job,
        timing,
        comparison.lanes,
        lane => lane.projectedAfterRecommendedKwh,
    );

    const title = `${job.name} ${isNow ? 'now' : formatWhen(comparison.recommendedStart, nowSec, timeZone)}`;

    let subtitle: string;
    if (claimsSaving) {
        subtitle = `About ${money(comparison.savings)} cheaper than now`;
    } else if (comparison.safety.kind === 'nowSafe') {
        subtitle = 'No cheaper time today';
    } else if (comparison.safety.kind === 'nowUnsafe') {
        const more = Math.max(0, comparison.recommendedCost - comparison.costNow);
        subtitle = `About ${money(more)} more than now, but it won't leave ${nameOf(comparison.safety.periodKey)} short`;
    } else {
        subtitle = `The least risky time, but a cloudy week could still leave ${nameOf(comparison.safety.periodKey)} short`;
    }

    const runKwh = (lane: SmartShiftBalanceLaneDTO, id: SmartShiftChoiceID): number => {
        const end = id === 'now' ? lane.projectedAfterStartNowKwh : lane.projectedAfterRecommendedKwh;
        return Math.max(lane.projectedKwh - end, 0);
    };

    const captionFor = (id: SmartShiftChoiceID): string => {
        const shares = comparison.lanes
            .map(lane => ({ name: nameOf(lane.periodKey), kwh: runKwh(lane, id) }))
            .filter(s => s.kwh > 0)
            .sort((a, b) => b.kwh - a.kwh);
        const total = shares.reduce((acc, s) => acc + s.kwh, 0);
        if (shares.length === 0 || total <= 0) return '';
        const first = shares[0];
        if (first.kwh / total >= 0.95) return `All ${first.name}`;
        if (first.kwh / total > 0.5) return `Mostly ${first.name}`;
        if (shares.length === 1) return `All ${first.name}`;
        return `${first.name} and ${shares[1].name}`;
    };

    const nowChoice: SmartShiftChoice = {
        id: 'now',
        label: 'Now',
        price: money(comparison.costNow),
        caption: captionFor('now'),
    };
    const choices: SmartShiftChoice[] = isNow
        ? [nowChoice]
        : [
              {
                  id: 'recommended',
                  label: capitalized(formatWhen(comparison.recommendedStart, nowSec, timeZone)),
                  price: money(comparison.recommendedCost),
                  caption: captionFor('recommended'),
              },
              nowChoice,
          ];

    const nowClause = (draw: Draw, crossesPeriods: boolean): string => {
        const period = nameOf(draw.key);
        if (draw.fromBank >= draw.kwh / 2) {
            return `Starting now uses your ${period} bank, giving up ${rateText(draw.key, true)} in credit.`;
        }
        const bought = draw.fromBank > 0.05 ? 'most of it is bought' : "it's bought";
        return `Starting now runs ${crossesPeriods ? 'into' : 'during'} ${period}, where you ${bankPhrase(draw.key)}, so ${bought} at ${rateText(draw.key, false)}.`;
    };

    const laterClause = (draw: Draw, total: number, timeStr: string): string => {
        const period = nameOf(draw.key);
        const mostly = total > 0 && draw.kwh / total < 0.95 ? 'mostly ' : '';
        if (draw.fromBank < draw.kwh / 2) {
            return `${capitalized(timeStr)} it's ${mostly}bought at the ${period} rate of ${rateText(draw.key, false)}.`;
        }
        const projected =
            draw.fromBank > Math.max(startKwh(draw.key) ?? 0, 0) + 0.5 && draw.bankWithoutRun !== null
                ? `, projected at ${signedKwh(draw.bankWithoutRun)} kWh by ${formatShortDate(comparison.projectionEnd, timeZone)}`
                : '';
        return `${capitalized(timeStr)} it ${mostly}uses your ${period} bank${projected}, giving up ${rateText(draw.key, true)} in credit.`;
    };

    let why = '';
    if (isNow) {
        const activeSeg = timing.tariffTimeline.find(s => s.start <= nowSec && nowSec < s.end);
        if (activeSeg) {
            const period = nameOf(activeSeg.periodKey);
            const total = nowDraws.reduce((sum, d) => sum + d.kwh, 0);
            const covered = nowDraws.reduce((sum, d) => sum + d.fromBank, 0);
            if (roundedKwh(covered) <= 0) {
                why = `It's ${period}; this run is bought at the full rate.`;
            } else {
                const share = total <= 0 || covered >= total - 0.05 ? 'all' : covered / total >= 0.5 ? 'most' : 'some';
                const banks = nowDraws.length > 1 ? 'your banks cover' : `your ${period} bank covers`;
                why = `It's ${period}, and ${banks} ${share} of this run.`;
            }
        }
    } else {
        const timeStr = formatWhen(comparison.recommendedStart, nowSec, timeZone);
        if (comparison.safety.kind === 'nowUnsafe') {
            const warning = `Starting now would draw on your ${nameOf(comparison.safety.periodKey)} bank, which a cloudy week could leave more than ${SAFETY_SHORTFALL_KWH} kWh short by ${formatShortDate(comparison.safetyEnd, timeZone)}.`;
            const laterMain = [...laterDraws].sort((a, b) => b.kwh - a.kwh)[0];
            why = laterMain
                ? `${warning} ${laterClause(laterMain, laterDraws.reduce((s, d) => s + d.kwh, 0), timeStr)}`
                : warning;
        } else {
            const nowMain = [...nowDraws].sort((a, b) => b.kwh - a.kwh)[0];
            const laterMain = [...laterDraws].sort((a, b) => b.kwh - a.kwh)[0];
            if (nowMain && laterMain && nowMain.key !== laterMain.key) {
                why = `${nowClause(nowMain, nowDraws.length > 1)} ${laterClause(laterMain, laterDraws.reduce((s, d) => s + d.kwh, 0), timeStr)}`;
            } else if (nowMain && laterMain) {
                const laterKwhMap = new Map(laterDraws.map(d => [d.key, d.kwh]));
                const heavier = nowDraws
                    .map(d => ({ key: d.key, extra: d.kwh - (laterKwhMap.get(d.key) ?? 0) }))
                    .filter(d => d.extra > 0.000_001)
                    .sort((a, b) => b.extra - a.extra)[0];
                if (heavier) {
                    why = `Starting now puts more of it in ${nameOf(heavier.key)}, where you ${bankPhrase(heavier.key)}. Run ${timeStr} so less of it lands there.`;
                } else {
                    why = `Starting ${timeStr} costs less than starting now.`;
                }
            } else {
                why = `Starting ${timeStr} costs less than starting now.`;
            }
        }
    }

    const costPerKwh = (draw: Draw): number => {
        if (draw.kwh <= 0) return 0;
        const sell = rateValue(draw.key, true) ?? 0;
        const buy = rateValue(draw.key, false) ?? 0;
        return (draw.fromBank * sell + (draw.kwh - draw.fromBank) * buy) / draw.kwh;
    };

    const showsGuidance = claimsSaving || (isNow && comparison.safety.kind === 'nowSafe');
    let checkKey: string | null = null;
    if (showsGuidance) {
        const activeDraws = isNow ? nowDraws : laterDraws;
        const largest = [...activeDraws].sort((a, b) => b.kwh - a.kwh)[0];
        if (largest) {
            const isUniqLowestCost = activeDraws.every(
                d => d.key === largest.key || costPerKwh(d) > costPerKwh(largest) + 0.000_001,
            );
            const isUniqLowestBuy = activeDraws.every(
                d =>
                    d.key === largest.key ||
                    (rateValue(d.key, false) ?? 0) > (rateValue(largest.key, false) ?? 0) + 0.000_001,
            );
            const hasHigherBuy = timing.pricingPeriods.some(
                p => p.buyRate > (rateValue(largest.key, false) ?? 0),
            );
            if ((isUniqLowestCost || isUniqLowestBuy) && hasHigherBuy) {
                checkKey = largest.key;
            }
        }
    }

    let warningKey: string | null = null;
    if (showsGuidance && !isNow && nowDraws.length > 0) {
        const highest = [...nowDraws].sort((a, b) => costPerKwh(b) - costPerKwh(a))[0];
        const tieCount = nowDraws.filter(
            d => Math.abs(costPerKwh(d) - costPerKwh(highest)) < 0.000_001,
        ).length;
        const laterTotal = laterDraws.reduce((s, d) => s + d.kwh, 0);
        if (tieCount === 1 && laterTotal > 0) {
            const laterAvg = laterDraws.reduce((s, d) => s + costPerKwh(d) * d.kwh, 0) / laterTotal;
            if (costPerKwh(highest) > laterAvg) {
                warningKey = highest.key;
            }
        }
    }

    const barExplanation = (
        lane: SmartShiftBalanceLaneDTO,
        id: SmartShiftChoiceID,
        energy: number,
        totalText: string,
    ): string => {
        const period = nameOf(lane.periodKey);
        if (energy <= 0) return `${period}: ${totalText}. This job adds nothing here.`;
        const without = endLabel(lane.projectedKwh);
        const opening = `${period}: ${without} without this job, ${totalText} with it.`;
        const draws = id === 'now' ? nowDraws : laterDraws;
        const draw = draws.find(d => d.key === lane.periodKey);
        if (!draw) return opening;
        const usesBank = draw.fromBank >= 0.05;
        const buys = draw.kwh - draw.fromBank >= 0.05;
        if (usesBank && buys) {
            return `${opening} It uses the bank, then buys the rest at ${rateText(draw.key, false)}.`;
        }
        if (usesBank) {
            return `${opening} It uses the bank, which costs only the ${rateText(draw.key, true)} credit.`;
        }
        return `${opening} It's bought at ${rateText(draw.key, false)}.`;
    };

    const lowestBuy = timing.pricingPeriods.reduce((min, p) => Math.min(min, p.buyRate), Infinity);
    const highestBuy = timing.pricingPeriods.reduce((max, p) => Math.max(max, p.buyRate), -Infinity);

    const rateBars: SmartShiftBar[] = comparison.lanes
        .map((lane, offset) => {
            const buyRate = rateValue(lane.periodKey, false) ?? 0;
            const recKwh = runKwh(lane, 'recommended');
            const nowKwh = runKwh(lane, 'now');
            const recRounded = roundedKwh(recKwh);
            const nowRounded = roundedKwh(nowKwh);
            const recTotal = endLabel(lane.projectedAfterRecommendedKwh);
            const nowTotal = endLabel(lane.projectedAfterStartNowKwh);

            const bar: SmartShiftBar = {
                periodKey: lane.periodKey,
                name: nameOf(lane.periodKey),
                rate: rateText(lane.periodKey, false),
                buyRate,
                baselinePosition: -lane.projectedKwh,
                recommended: {
                    runKwh: recKwh,
                    totalPosition: -lane.projectedAfterRecommendedKwh,
                    runLabel: recRounded > 0 ? `+${recRounded}` : null,
                    total: recTotal,
                    explanation: barExplanation(lane, 'recommended', recRounded, recTotal),
                },
                now: {
                    runKwh: nowKwh,
                    totalPosition: -lane.projectedAfterStartNowKwh,
                    runLabel: nowRounded > 0 ? `+${nowRounded}` : null,
                    total: nowTotal,
                    explanation: barExplanation(lane, 'now', nowRounded, nowTotal),
                },
            };

            if (bar.periodKey === checkKey) {
                if (isNow) {
                    bar.now.badge = 'cheapest';
                    bar.now.badgeLabel = bar.buyRate === lowestBuy ? 'Least expensive' : undefined;
                } else {
                    bar.recommended.badge = 'cheapest';
                    bar.recommended.badgeLabel = bar.buyRate === lowestBuy ? 'Least expensive' : undefined;
                }
            }
            if (bar.periodKey === warningKey) {
                bar.now.badge = 'priciest';
                bar.now.badgeLabel = bar.buyRate === highestBuy ? 'Most expensive' : undefined;
            }

            return { offset, bar };
        })
        .sort((a, b) => (a.bar.buyRate === b.bar.buyRate ? a.offset - b.offset : b.bar.buyRate - a.bar.buyRate))
        .map(item => item.bar);

    let slot: SmartShiftSlot | null = null;
    if (claimsSaving && !isNow) {
        const candidates = rateBars.filter(bar => bar.recommended.runKwh - bar.now.runKwh > 0.05);
        candidates.sort((a, b) => {
            const gainA = a.recommended.runKwh - a.now.runKwh;
            const gainB = b.recommended.runKwh - b.now.runKwh;
            if (Math.abs(gainA - gainB) > 0.000_001) return gainB - gainA;
            const drawA = laterDraws.find(d => d.key === a.periodKey);
            const drawB = laterDraws.find(d => d.key === b.periodKey);
            const costA = drawA ? costPerKwh(drawA) : Infinity;
            const costB = drawB ? costPerKwh(drawB) : Infinity;
            return costA - costB;
        });
        const best = candidates[0];
        if (best) {
            const amount = money(comparison.savings);
            slot = {
                periodKey: best.periodKey,
                extraKwh: best.recommended.runKwh - best.now.runKwh,
                label: `Save ${amount}`,
                accessibilityLabel: `Save about ${amount} by starting ${formatWhen(comparison.recommendedStart, nowSec, timeZone)}`,
            };
        }
    }

    const projectionEndDate = formatShortDate(comparison.projectionEnd, timeZone);
    const projectionEndPhrase = comparison.projectionEndsAtRateChange
        ? `by ${projectionEndDate}, when rates or plans change,`
        : comparison.projectionEnd === billingCycleEndSec
          ? `by ${projectionEndDate} (bill date),`
          : `by ${projectionEndDate},`;

    const makeBreakdown = (breakdownTitle: string, totalCost: number, draws: Draw[]): SmartShiftCostBreakdown => {
        const lines: SmartShiftCostLine[] = [];
        const breakdownNotes: string[] = [];
        for (const draw of draws) {
            const period = nameOf(draw.key);
            const bought = draw.kwh - draw.fromBank;
            if (draw.fromBank >= 0.05) {
                lines.push({
                    period,
                    detail: `${draw.fromBank.toFixed(1)} kWh from your bank × ${rateText(draw.key, true)} credit`,
                    amount: money(draw.fromBank * (rateValue(draw.key, true) ?? 0)),
                });
                if (draw.bankWithoutRun !== null) {
                    const today = startKwh(draw.key) ?? 0;
                    breakdownNotes.push(
                        `${period} bank is ${signedKwh(today)} now, projecting ${signedKwh(draw.bankWithoutRun)} ${projectionEndPhrase} ${signedKwh(draw.bankWithoutRun - draw.kwh)} after this charge.`,
                    );
                }
            }
            if (bought >= 0.05) {
                lines.push({
                    period,
                    detail: `${bought.toFixed(1)} kWh bought × ${rateText(draw.key, false)}`,
                    amount: money(bought * (rateValue(draw.key, false) ?? 0)),
                });
            }
        }
        return {
            title: breakdownTitle,
            total: money(totalCost),
            lines,
            notes: breakdownNotes,
        };
    };

    const startNowBreakdown = makeBreakdown(nowLabel, comparison.costNow, nowDraws);
    const costBreakdowns = isNow
        ? [startNowBreakdown]
        : [
              makeBreakdown(`${verb} ${formatWhen(comparison.recommendedStart, nowSec, timeZone)}`, comparison.recommendedCost, laterDraws),
              startNowBreakdown,
          ];

    let ruledOutNote: string | null = null;
    if (comparison.ruledOut) {
        const ruledTime =
            comparison.ruledOut.start <= comparison.horizonStart
                ? 'now'
                : formatWhen(comparison.ruledOut.start, nowSec, timeZone);
        ruledOutNote = `${gerund(verb)} ${ruledTime} would be cheaper if the sun holds, but a cloudy week could leave ${nameOf(comparison.ruledOut.periodKey)} more than ${SAFETY_SHORTFALL_KWH} kWh short by ${formatShortDate(comparison.safetyEnd, timeZone)}, so it isn't suggested.`;
    }

    const notes: string[] = [];
    if (evaluation.projection !== 'forecast') {
        notes.push(
            comparison.usesHistory ? SMART_SHIFT_COPY.noForecastHistoryNote : SMART_SHIFT_COPY.noForecastNote,
        );
    }
    if (comparison.hasUnobservedBalance) {
        notes.push(SMART_SHIFT_COPY.unobservedBalanceNote);
    }

    const betterJobHint = buildBetterJobHint(job.id, model.jobs, model.evaluations, minorUnit, currencyCode);

    return {
        kind: 'verdict',
        verdict: {
            title,
            subtitle,
            isNow,
            claimsSaving,
            choices,
            chartTitle: 'Distance to net zero',
            chartSubtitle: `kWh owed or banked by ${formatShortDate(comparison.projectionEnd, timeZone)}`,
            rateBars,
            slot,
            why,
            notes,
            ruledOutNote,
            costBreakdowns,
            periodRows: buildPeriodRows(timing, currencyCode),
            assumptions: comparison.assumptions,
            betterJobHint,
            projection: evaluation.projection ?? null,
        },
    };
}

export interface SmartShiftBarGeometryResult {
    height: number;
    zeroY: number;
    pointsPerKwh: number;
    tornKeys: Set<string>;
    bars: Record<
        string,
        {
            isTorn: boolean;
            baseRange: [number, number];
            stumpRange: [number, number] | null;
            blockRange: [number, number];
            slotRange: [number, number] | null;
            totalLabelY: number;
            nameTop: number;
        }
    >;
}

const GEOMETRY_CONSTANTS = {
    minimumSlotHeight: 22,
    minimumBlockHeight: 3,
    maximumPointsPerKwh: 8,
    tearThreshold: 1.5,
    stumpHeight: 20,
    cutSlant: 12,
    cutGap: 6,
    tornLift: 46,
    headroom: 42,
    totalLabelRoom: 20,
    bottomInset: 2,
    nameGap: 5,
} as const;

function barSpan(bar: SmartShiftBar, slot: SmartShiftSlot | null): number {
    const slotTop = slot?.periodKey === bar.periodKey ? bar.now.runKwh + slot.extraKwh : 0;
    return Math.max(bar.now.runKwh, bar.recommended.runKwh, slotTop);
}

export function computeSmartShiftBarGeometry(
    bars: SmartShiftBar[],
    slot: SmartShiftSlot | null,
    plotHeight = 220,
    activeChoice: SmartShiftChoiceID = 'recommended',
): SmartShiftBarGeometryResult {
    const spans = new Map<string, number>();
    let maxSpan = 0;
    for (const bar of bars) {
        const s = barSpan(bar, slot);
        spans.set(bar.periodKey, s);
        if (s > maxSpan) maxSpan = s;
    }

    const tornKeys = new Set<string>();
    for (const bar of bars) {
        if (maxSpan > 0 && Math.abs(bar.baselinePosition) > maxSpan * GEOMETRY_CONSTANTS.tearThreshold) {
            tornKeys.add(bar.periodKey);
        }
    }

    const above: Array<{ kwh: number; points: number }> = [{ kwh: 0, points: 0 }];
    const below: Array<{ kwh: number; points: number }> = [{ kwh: 0, points: 0 }];
    for (const bar of bars) {
        const span = spans.get(bar.periodKey) ?? 0;
        if (!tornKeys.has(bar.periodKey)) {
            above.push({ kwh: Math.max(0, bar.baselinePosition + span), points: 0 });
            below.push({ kwh: Math.max(0, -bar.baselinePosition), points: 0 });
        } else if (bar.baselinePosition > 0) {
            above.push({ kwh: span, points: GEOMETRY_CONSTANTS.tornLift });
        } else {
            below.push({ kwh: span, points: GEOMETRY_CONSTANTS.tornLift });
        }
    }

    const available = Math.max(plotHeight - GEOMETRY_CONSTANTS.headroom - GEOMETRY_CONSTANTS.bottomInset, 1);
    let scale: number = GEOMETRY_CONSTANTS.maximumPointsPerKwh;
    for (const top of above) {
        for (const bottom of below) {
            if (top.kwh + bottom.kwh > 0) {
                scale = Math.min(scale, Math.max(available - top.points - bottom.points, 1) / (top.kwh + bottom.kwh));
            }
        }
    }

    const upward = Math.max(...above.map(r => r.kwh * scale + r.points));
    const downward = Math.max(...below.map(r => r.kwh * scale + r.points));
    const zeroY = GEOMETRY_CONSTANTS.headroom + upward;
    const height = GEOMETRY_CONSTANTS.headroom + upward + downward + GEOMETRY_CONSTANTS.bottomInset;

    const yFor = (position: number, bar: SmartShiftBar): number => {
        if (!tornKeys.has(bar.periodKey)) {
            return zeroY - position * scale;
        }
        const baseline = bar.baselinePosition;
        if (baseline > 0) {
            return zeroY - GEOMETRY_CONSTANTS.tornLift - (position - baseline) * scale;
        }
        const top = baseline + (spans.get(bar.periodKey) ?? 0);
        return zeroY + GEOMETRY_CONSTANTS.tornLift + (top - position) * scale;
    };

    const barGeometries: SmartShiftBarGeometryResult['bars'] = {};
    for (const bar of bars) {
        const isTorn = tornKeys.has(bar.periodKey);
        const end = yFor(bar.baselinePosition, bar);
        const tear = GEOMETRY_CONSTANTS.stumpHeight - GEOMETRY_CONSTANTS.cutSlant + GEOMETRY_CONSTANTS.cutGap;
        const baseRange: [number, number] = !isTorn
            ? [Math.min(zeroY, end), Math.max(zeroY, end)]
            : bar.baselinePosition > 0
              ? [end, zeroY - tear]
              : [zeroY + tear, end];

        const stumpRange: [number, number] | null = !isTorn
            ? null
            : bar.baselinePosition > 0
              ? [zeroY - GEOMETRY_CONSTANTS.stumpHeight, zeroY]
              : [zeroY, zeroY + GEOMETRY_CONSTANTS.stumpHeight];

        const state = activeChoice === 'now' ? bar.now : bar.recommended;
        const blockBottom = yFor(bar.baselinePosition, bar);
        const blockTopRaw = yFor(state.totalPosition, bar);
        const blockTop = state.runKwh > 0 ? Math.min(blockTopRaw, blockBottom - GEOMETRY_CONSTANTS.minimumBlockHeight) : blockBottom;
        const blockRange: [number, number] = [blockTop, blockBottom];

        let slotRange: [number, number] | null = null;
        if (slot && slot.periodKey === bar.periodKey) {
            const slotBottom = yFor(bar.now.totalPosition, bar);
            const slotTop = Math.min(
                yFor(bar.now.totalPosition + slot.extraKwh, bar),
                slotBottom - GEOMETRY_CONSTANTS.minimumSlotHeight,
            );
            slotRange = [Math.max(0, slotTop), slotBottom];
        }

        const showSlot = activeChoice === 'now' && slotRange !== null;
        const totalLabelY =
            Math.min(zeroY, blockRange[0], showSlot && slotRange ? slotRange[0] : Infinity) -
            GEOMETRY_CONSTANTS.totalLabelRoom / 2;
        const nameTop = Math.max(zeroY, baseRange[1], end) + GEOMETRY_CONSTANTS.nameGap;

        barGeometries[bar.periodKey] = {
            isTorn,
            baseRange,
            stumpRange,
            blockRange,
            slotRange,
            totalLabelY,
            nameTop,
        };
    }

    return {
        height,
        zeroY,
        pointsPerKwh: scale,
        tornKeys,
        bars: barGeometries,
    };
}
