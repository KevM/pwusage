import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { callPWUsageCoreJson } from './pwusage-core-wasm';

const fixtureUrl = new URL(
    '../../../ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/savings-wasm.json',
    import.meta.url,
);
const shouldTestWasm = Boolean(process.env.CI) || existsSync('wasm/pwusage-core.wasm');

interface Fixture {
    expected: Record<string, number>;
    [key: string]: unknown;
}

describe('Savings Wasm', () => {
    it.runIf(shouldTestWasm)('matches native costs, history coverage and Payback', async () => {
        const { expected, ...input } = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as Fixture;
        const result = await callPWUsageCoreJson<typeof input, {
            cycleStart: number;
            cycleEnd: number;
            payback: unknown;
            lifetime: {
                costs: Record<string, number>;
                daysWithData: number;
                coverageGaps: { cause: string; days: number }[];
            };
        }>('savings_evaluate', input);

        expect(result.cycleStart).toBe(Date.parse('2026-06-01T06:00:00Z') / 1000);
        expect(result.cycleEnd).toBe(Date.parse('2026-07-01T06:00:00Z') / 1000);
        for (const [scenario, cost] of Object.entries(expected)) {
            expect(result.lifetime.costs[scenario]).toBeCloseTo(cost, 9);
        }
        expect(result.lifetime.daysWithData).toBe(1);
        expect(result.lifetime.coverageGaps).toEqual([
            { cause: 'noData', days: 2, ranges: [{ first: '2026-06-11', last: '2026-06-12' }] },
        ]);
        expect(result.payback).toMatchObject({
            components: [{
                component: 'solar',
                netCost: 72,
                paidToDate: expect.closeTo(0.15, 9),
                breakEven: { needsFullYear: { countedDays: 1 } },
            }],
            assumptions: { solarDeclineMeasured: true, solarDecline: 0.008 },
        });
    });
});
