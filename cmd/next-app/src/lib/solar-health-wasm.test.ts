import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateSolarHealthWasm } from './solar-health-wasm';

const fixtureUrl = new URL(
    '../../../ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/solar-health-wasm.json',
    import.meta.url,
);
const shouldTestWasm = Boolean(process.env.CI) || existsSync('wasm/pwusage-core.wasm');

describe('Solar Health Wasm', () => {
    it.runIf(shouldTestWasm).each(['manual', 'detected'] as const)(
        'matches native withholding rules for a %s layout without weather',
        async source => {
            const fixture = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as Parameters<typeof evaluateSolarHealthWasm>[0];
            const input = source === 'manual' ? fixture : { ...fixture, manual: null };
            const result = await evaluateSolarHealthWasm(input);
            expect(result).toMatchObject({ report: { source, allFindings: [] }, inspection: { years: expect.any(Array) } });
            expect(result.source).toBe(source);
            expect(result.score).toBeUndefined();
            expect(result.findings).toEqual([]);
            expect(result.trend.years).toEqual([]);
            expect(result.trend.hasEnoughHistoryForTrend).toBe(false);
        },
    );
});

describe('Solar Health year input from flow slots', () => {
    it('equals the input built from samples', async () => {
        const { makeSolarHealthYearWasmInput, makeSolarHealthYearWasmInputFromFlows } = await import('./solar-health-wasm');
        const { flowDayInput } = await import('./savings-wasm');
        const timeZone = 'America/Chicago';
        const days = [0, 1].map(n => {
            const dayStart = new Date(Date.UTC(2025, 2, 8 + n, 6));
            const slots = n === 0 ? 288 : 276;
            return {
                dayStart, status: 'complete' as const, fetchedAt: dayStart, expectedSlots: slots,
                samples: Array.from({ length: slots }, (_, i) => ({
                    timestamp: new Date(+dayStart + i * 300000),
                    solarWh: i % 9 === 0 ? -0.04 : i % 13 === 0 ? Number.NaN : (i * 7.3456) % 400,
                    loadWh: 1, gridWh: 1, batteryWh: 0, batterySoc: null,
                })).filter((_, i) => i % 17 !== 0),
            };
        });
        const row = { latitude: 30, longitude: -97, result: null, manualLayout: null } as unknown as Parameters<typeof makeSolarHealthYearWasmInput>[2];
        const fromSamples = makeSolarHealthYearWasmInput(2025, days, row, timeZone);
        const fromFlows = makeSolarHealthYearWasmInputFromFlows(
            2025, JSON.parse(JSON.stringify(days.map(day => flowDayInput(day, timeZone)))), row, timeZone,
        );
        // The core receives JSON, where -0 is 0 and NaN never appears (both paths drop it).
        expect(JSON.stringify(fromFlows)).toBe(JSON.stringify(fromSamples));
        expect(fromSamples.timestamps.length).toBeGreaterThan(400);
    });
});
