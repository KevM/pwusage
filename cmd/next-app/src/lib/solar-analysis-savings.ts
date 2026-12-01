import { createHash } from 'node:crypto';
import { formatSiteDate } from './date-utils';
import { checkIoDeadline } from './io-deadline';
import { digestsBetween } from './solar-analysis-history';
import {
    finishSavingsWasm,
    INITIAL_BATTERY_CARRY,
    priceSavingsRunWasm,
    savingsCyclesWasm,
    type FlowDayInput,
    type SavingsBatteryCarry,
    type SavingsCycle,
    type SavingsCycleResult,
    type SavingsWasmResult,
} from './savings-wasm';
import type { SiteTariffsTimelineResponse } from './tariff-contract';

/*
 * Savings priced one billing cycle at a time and cached per cycle. A cycle's result depends on its days,
 * the pricing inputs and the fixed-rate battery state entering it, so the key is those three; the finish
 * step turns every cycle's result into the same figures `savings_evaluate` gives over all days.
 * Design: docs/superpowers/specs/2026-12-01-solar-analysis-checkpoints-design.md.
 */

/** Bump when the cycle result's meaning changes: every cycle is priced again. */
export const SAVINGS_CACHE_VERSION = 1;
/** Estimate for a cycle never priced before (Vercel prices about 0.3 s a cycle). */
const DEFAULT_CYCLE_MS = 400;

export interface SavingsCycleCacheEntry {
    /** Days and pricing inputs, without the battery carry. */
    inputKey: string;
    carryIn: SavingsBatteryCarry;
    result: SavingsCycleResult;
    carryOut: SavingsBatteryCarry;
    ms: number;
}

export interface SavingsCycleCache {
    version: number;
    /** By cycle start, epoch seconds. */
    cycles: Record<string, SavingsCycleCacheEntry>;
}

/** Decides whether another unit of work fits in this invocation. */
export interface WorkBudget {
    /** May work estimated to take `estimateMs` start now? */
    allows(estimateMs: number): boolean;
    /** Work must make progress: true once if nothing has been done for this phase yet and time is not short. */
    mustProgress(): boolean;
}

export type SavingsIncrementalResult =
    | { complete: false; cache: SavingsCycleCache; computed: number; cached: number; total: number }
    | {
        complete: true; savings: SavingsWasmResult; cache: SavingsCycleCache;
        computed: number; cached: number; total: number; finishMs: number;
    };

function hashValue(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Every timeline input the core reads while pricing, plus the billing day. Not costs other than the Powerwall day. */
export function savingsPricingKey(timeline: SiteTariffsTimelineResponse, billingDay: number): string {
    return hashValue([
        SAVINGS_CACHE_VERSION, billingDay, timeline.version, timeline.timezone, timeline.periods,
        timeline.referencePeriods, timeline.battery, timeline.holidayDates,
        timeline.systemCosts?.powerwall?.installDate ?? null,
    ]);
}

function sameCarry(a: SavingsBatteryCarry, b: SavingsBatteryCarry): boolean {
    return (a.startDay ?? null) === (b.startDay ?? null) && (a.stateWh ?? null) === (b.stateWh ?? null);
}

function cycleYear(cycle: SavingsCycle, timeZone: string): string {
    return formatSiteDate(new Date(cycle.start * 1000), timeZone).slice(0, 4);
}

export async function evaluateSavingsIncremental(params: {
    timeline: SiteTariffsTimelineResponse;
    billingDay: number;
    now: Date;
    /** The first day with samples: lifetime and the cycles start here. */
    first: Date;
    digests: Map<string, string>;
    loadDays: (start: Date, end: Date) => Promise<FlowDayInput[]>;
    cache: SavingsCycleCache | null;
    budget: WorkBudget;
    measuredAgingPercentPerYear?: number;
}): Promise<SavingsIncrementalResult> {
    const { timeline, billingDay, now, digests, budget } = params;
    const timeZone = timeline.timezone;
    const old = params.cache?.version === SAVINGS_CACHE_VERSION ? params.cache.cycles : {};
    const { cycles } = await savingsCyclesWasm({ timeline, billingDay, now: +now / 1000, firstDayStart: +params.first / 1000 });
    const pricingKey = savingsPricingKey(timeline, billingDay);
    // 128 bits is plenty for a per-cycle key and keeps the cached row small.
    const inputKeys = cycles.map(cycle => hashValue([
        pricingKey, cycle.start, cycle.end,
        digestsBetween(digests, new Date(cycle.start * 1000), new Date(cycle.end * 1000), timeZone),
    ]).slice(0, 32));
    const maybeClean = (index: number) => old[String(cycles[index].start)]?.inputKey === inputKeys[index];

    const next: Record<string, SavingsCycleCacheEntry> = {};
    const results: SavingsCycleResult[] = [];
    let carry = INITIAL_BATTERY_CARRY;
    let computed = 0;
    let cached = 0;
    let index = 0;
    while (index < cycles.length) {
        const startKey = String(cycles[index].start);
        const entry = old[startKey];
        if (entry && entry.inputKey === inputKeys[index] && sameCarry(entry.carryIn, carry)) {
            next[startKey] = entry;
            results.push(entry.result);
            carry = entry.carryOut;
            cached++;
            index++;
            continue;
        }
        // A cycle whose days and prices match but whose carry doesn't is usually followed by more of the
        // same, so price the rest of its year in one call instead of stopping at each cached cycle.
        const cascading = maybeClean(index);
        const year = cycleYear(cycles[index], timeZone);
        let end = index + 1;
        while (end < cycles.length && cycleYear(cycles[end], timeZone) === year && (cascading || !maybeClean(end))) end++;
        const estimate = (from: number, to: number) => cycles.slice(from, to)
            .reduce((sum, cycle) => sum + (old[String(cycle.start)]?.ms ?? DEFAULT_CYCLE_MS), 0);
        if (!budget.allows(estimate(index, end))) {
            if (!budget.mustProgress()) {
                for (let rest = index; rest < cycles.length; rest++) {
                    const restKey = String(cycles[rest].start);
                    if (old[restKey]?.inputKey === inputKeys[rest]) next[restKey] = old[restKey];
                }
                return { complete: false, cache: { version: SAVINGS_CACHE_VERSION, cycles: next }, computed, cached, total: cycles.length };
            }
            end = index + 1;
        }
        checkIoDeadline();
        const run = cycles.slice(index, end);
        const started = performance.now();
        const days = await params.loadDays(new Date(run[0].start * 1000), new Date(run[run.length - 1].end * 1000));
        const priced = await priceSavingsRunWasm({ days, cycles: run, carry, timeline, now: +now / 1000 });
        const ms = Math.round((performance.now() - started) / run.length);
        if (priced.cycles.length !== run.length) throw new Error('Savings run priced a different number of cycles');
        priced.cycles.forEach((cycle, offset) => {
            next[String(run[offset].start)] = {
                inputKey: inputKeys[index + offset], carryIn: carry, result: cycle.result, carryOut: cycle.carry, ms,
            };
            results.push(cycle.result);
            carry = cycle.carry;
        });
        computed += run.length;
        index = end;
    }

    checkIoDeadline();
    const finishStarted = performance.now();
    const savings = await finishSavingsWasm({
        cycles: results, firstStoredDay: +params.first / 1000, batteryStartDay: carry.startDay ?? null,
        timeline, billingDay, now: +now / 1000, measuredAgingPercentPerYear: params.measuredAgingPercentPerYear,
    });
    return {
        complete: true, savings, cache: { version: SAVINGS_CACHE_VERSION, cycles: next },
        computed, cached, total: cycles.length, finishMs: performance.now() - finishStarted,
    };
}
