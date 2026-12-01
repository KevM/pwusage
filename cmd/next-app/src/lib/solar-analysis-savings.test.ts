import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ cycles: vi.fn(), price: vi.fn(), finish: vi.fn() }));
vi.mock('./savings-wasm', () => ({
    INITIAL_BATTERY_CARRY: {},
    savingsCyclesWasm: mocks.cycles,
    priceSavingsRunWasm: mocks.price,
    finishSavingsWasm: mocks.finish,
}));

import { evaluateSavingsIncremental, type SavingsCycleCache, type WorkBudget } from './solar-analysis-savings';
import type { SavingsBatteryCarry, SavingsCycle } from './savings-wasm';
import type { SiteTariffsTimelineResponse } from './tariff-contract';

const tz = 'UTC';
const timeline = {
    timezone: tz, version: 2, periods: [{}], referencePeriods: [{}], battery: null, holidayDates: [], systemCosts: null,
} as unknown as SiteTariffsTimelineResponse;
const utc = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / 1000;
/** Monthly cycles from 2024-11 through 2026-02 (16 cycles, three calendar years). */
const cycles: SavingsCycle[] = Array.from({ length: 16 }, (_, i) => {
    const month = (y: number, m: number) => `${y + Math.floor((m - 1) / 12)}-${String(((m - 1) % 12) + 1).padStart(2, '0')}-01`;
    return { start: utc(month(2024, 11 + i)), end: utc(month(2024, 12 + i)) };
});
const digests = () => new Map(cycles.map(c => [new Date(c.start * 1000).toISOString().slice(0, 7), 'd0']));
const open = (): WorkBudget => ({ allows: () => true, mustProgress: () => false });
/** The fake core's carry after a cycle: the battery started in the first cycle, and the state is the cycle start. */
const carryAfter = (cycle: SavingsCycle, shift = 0): SavingsBatteryCarry => ({ startDay: '2024-11-01', stateWh: cycle.start + shift });
const loadDays = vi.fn(async () => []);

function run(o: { cache?: SavingsCycleCache | null; budget?: WorkBudget; digests?: Map<string, string> } = {}) {
    return evaluateSavingsIncremental({
        timeline, billingDay: 1, now: new Date('2026-02-15T00:00:00Z'), first: new Date(cycles[0].start * 1000),
        digests: o.digests ?? digests(), loadDays, cache: o.cache ?? null, budget: o.budget ?? open(),
    });
}

let shift = 0;
beforeEach(() => {
    vi.resetAllMocks();
    shift = 0;
    loadDays.mockResolvedValue([]);
    mocks.cycles.mockResolvedValue({ cycles });
    mocks.price.mockImplementation(async (input: { cycles: SavingsCycle[] }) => ({
        cycles: input.cycles.map(cycle => ({ result: { start: cycle.start }, carry: carryAfter(cycle, shift) })),
    }));
    mocks.finish.mockImplementation(async (input: unknown) => ({ input }));
});

const pricedStarts = () => mocks.price.mock.calls.flatMap(([input]) => input.cycles.map((c: SavingsCycle) => c.start));

it('prices every cycle once, a calendar year per call, then finishes with them in order', async () => {
    const result = await run();
    expect(result.complete).toBe(true);
    expect(mocks.price).toHaveBeenCalledTimes(3);
    expect(mocks.price.mock.calls.map(([input]) => input.cycles.length)).toEqual([2, 12, 2]);
    // Each call starts from the carry the previous one ended with.
    expect(mocks.price.mock.calls[1][0].carry).toEqual(carryAfter(cycles[1]));
    expect(loadDays).toHaveBeenNthCalledWith(2, new Date(cycles[2].start * 1000), new Date(cycles[13].end * 1000));
    const finish = mocks.finish.mock.calls[0][0];
    expect(finish.cycles.map((c: { start: number }) => c.start)).toEqual(cycles.map(c => c.start));
    expect(finish.batteryStartDay).toBe('2024-11-01');
    expect(result).toMatchObject({ computed: 16, cached: 0, total: 16 });
});

it('reuses every cycle when nothing changed', async () => {
    const first = await run();
    mocks.price.mockClear();
    const second = await run({ cache: first.cache });
    expect(mocks.price).not.toHaveBeenCalled();
    expect(loadDays).toHaveBeenCalledTimes(3);
    expect(second).toMatchObject({ complete: true, computed: 0, cached: 16 });
    expect(mocks.finish.mock.calls[1][0].cycles).toEqual(mocks.finish.mock.calls[0][0].cycles);
});

it('re-prices only the cycles whose month changed when the carry after them is unchanged', async () => {
    const first = await run();
    mocks.price.mockClear();
    const changed = digests();
    changed.set('2025-04', 'd1');
    const second = await run({ cache: first.cache, digests: changed });
    expect(pricedStarts()).toEqual([utc('2025-04-01')]);
    expect(second).toMatchObject({ computed: 1, cached: 15 });
});

it('re-prices the rest of the year when a changed cycle leaves a different carry', async () => {
    const first = await run();
    mocks.price.mockClear();
    const changed = digests();
    changed.set('2025-04', 'd1');
    shift = 1;
    await run({ cache: first.cache, digests: changed });
    // April changes the carry; May onward re-prices to year end in one call, and so does 2026.
    expect(mocks.price.mock.calls.map(([input]) => input.cycles.map((c: SavingsCycle) => c.start)))
        .toEqual([[utc('2025-04-01')], cycles.slice(6, 14).map(c => c.start), cycles.slice(14).map(c => c.start)]);
});

it('checkpoints the priced and still-valid cycles when the budget runs out', async () => {
    const first = await run();
    mocks.price.mockClear();
    mocks.finish.mockClear();
    const changed = digests();
    changed.set('2024-12', 'd1');
    changed.set('2025-12', 'd1');
    let calls = 0;
    const budget: WorkBudget = { allows: () => ++calls === 1, mustProgress: () => false };
    const result = await run({ cache: first.cache, digests: changed, budget });
    expect(result.complete).toBe(false);
    expect(pricedStarts()).toEqual([utc('2024-12-01')]);
    expect(mocks.finish).not.toHaveBeenCalled();
    // Every cycle but the stale December 2025 survives for the next run.
    expect(Object.keys(result.cache.cycles)).toHaveLength(15);
    expect(result.cache.cycles[String(utc('2025-12-01'))]).toBeUndefined();
});

it('prices a single cycle when the phase must still make progress', async () => {
    const budget: WorkBudget = { allows: () => false, mustProgress: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) };
    const result = await run({ budget });
    expect(result.complete).toBe(false);
    expect(pricedStarts()).toEqual([cycles[0].start]);
    expect(Object.keys(result.cache.cycles)).toEqual([String(cycles[0].start)]);
});

it('ignores a cache from another version', async () => {
    const first = await run();
    mocks.price.mockClear();
    await run({ cache: { ...first.cache, version: 0 } });
    expect(pricedStarts()).toHaveLength(16);
});
