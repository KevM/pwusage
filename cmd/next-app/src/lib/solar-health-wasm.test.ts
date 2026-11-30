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
            expect(result.source).toBe(source);
            expect(result.score).toBeUndefined();
            expect(result.findings).toEqual([]);
            expect(result.trend.years).toEqual([]);
            expect(result.trend.hasEnoughHistoryForTrend).toBe(false);
        },
    );
});
