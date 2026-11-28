import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateBillOutlookWasm, type BillOutlookEvaluateInput } from './bill-outlook-wasm';
import type { MobileBillOutlook } from './mobile-dashboard-contract';
import type { SmartShiftPlanningSlotDTO } from './smart-shift-wasm';
import outlookFixtures from './test-support/bill-outlook-fixtures.json';

const shouldTestWasm = Boolean(process.env.CI) || existsSync('wasm/pwusage-core.wasm');

interface BillOutlookFixture {
    name: string;
    buckets: MobileBillOutlook['points'][number]['buckets'];
    expectedCost: number;
}

function makeSlots(gridNetExportKw: number | null, homeKw = 1, batteryNetChargeKw = 0): SmartShiftPlanningSlotDTO[] {
    const slots: SmartShiftPlanningSlotDTO[] = [];
    for (let minute = 0; minute < 1440; minute += 30) {
        slots.push({
            localMinute: minute,
            homeKw,
            batteryNetChargeKw,
            gridNetExportKw,
        });
    }
    return slots;
}

function makeHistory(
    observedIso: string,
    buckets: MobileBillOutlook['points'][number]['buckets'],
    tariffTimeline: MobileBillOutlook['tariffTimeline'],
    complete = true,
): MobileBillOutlook {
    return {
        points: [
            {
                date: observedIso,
                buckets,
                complete,
                estimatedCost: 0,
                periods: [],
            },
        ],
        observedThrough: observedIso,
        complete,
        tariffTimeline,
    };
}

describe('Bill Outlook Wasm evaluation', () => {
    it.runIf(shouldTestWasm)('matches canonical server pricing fixtures within 1e-6', async () => {
        const nowIso = '2026-06-15T12:00:00.000Z';
        const nowSec = Date.parse(nowIso) / 1000;
        const cycleEndSec = nowSec + 3600;
        const cycleEndIso = new Date(cycleEndSec * 1000).toISOString();

        for (const fixture of outlookFixtures as BillOutlookFixture[]) {
            const history = makeHistory(nowIso, fixture.buckets, [
                {
                    start: nowIso,
                    end: cycleEndIso,
                    periodKey: 'Standard',
                    name: 'Standard',
                    buyRate: 0.25,
                    sellRate: 0.05,
                    tariffName: 'OtherUtility',
                    periodName: 'Standard',
                },
            ]);
            const result = await evaluateBillOutlookWasm({
                history,
                context: { timeZone: 'UTC', slots: makeSlots(0), asOf: nowSec },
                forecast: [],
                nowSec,
                cycleEndSec,
            });
            expect(result.points.length, fixture.name).toBeGreaterThanOrEqual(2);
            const endPoint = result.points[result.points.length - 1];
            expect(endPoint.date, fixture.name).toBe(cycleEndIso);
            expect(endPoint.estimatedCost, fixture.name).toBeCloseTo(fixture.expectedCost, 6);
        }
    });

    it.runIf(shouldTestWasm)('tracks history-only vs solar forecast blend', async () => {
        const nowIso = '2026-06-15T12:00:00.000Z';
        const nowSec = Date.parse(nowIso) / 1000;
        const midIso = new Date((nowSec + 3600) * 1000).toISOString();
        const cycleEndSec = nowSec + 7200;
        const cycleEndIso = new Date(cycleEndSec * 1000).toISOString();
        const history = makeHistory(
            nowIso,
            [{ tariffName: 'Utility', periodName: 'Peak', netGridKwh: 10, buyRate: 0.3, sellRate: 0.04 }],
            [
                {
                    start: nowIso,
                    end: cycleEndIso,
                    periodKey: 'Peak',
                    name: 'Peak',
                    buyRate: 0.3,
                    sellRate: 0.04,
                    tariffName: 'Utility',
                    periodName: 'Peak',
                },
            ],
        );

        const historyOnly = await evaluateBillOutlookWasm({
            history,
            context: { timeZone: 'UTC', slots: makeSlots(1), asOf: nowSec },
            forecast: [],
            nowSec,
            cycleEndSec,
        });
        expect(historyOnly.usesHistory).toBe(true);
        expect(historyOnly.usesSolar).toBe(false);
        expect(historyOnly.points[historyOnly.points.length - 1].periods[0].netGridKwh).toBeCloseTo(8, 6);

        const blended = await evaluateBillOutlookWasm({
            history,
            context: { timeZone: 'UTC', slots: makeSlots(-1), asOf: nowSec },
            forecast: [{ periodStart: nowSec, periodEnd: Date.parse(midIso) / 1000, powerKw: 5 }],
            nowSec,
            cycleEndSec,
        });
        expect(blended.usesSolar).toBe(true);
        expect(blended.usesHistory).toBe(true);
        // Hour 1 (solar): -(5 - 1) = -4 kWh; Hour 2 (history): -(-1) = +1 kWh => 10 - 4 + 1 = 7 kWh.
        expect(blended.points[blended.points.length - 1].periods[0].netGridKwh).toBeCloseTo(7, 6);
    });

    it.runIf(shouldTestWasm)('enforces 30-minute without-history and 60-minute with-history observation gates', async () => {
        const observedIso = '2026-06-15T12:00:00.000Z';
        const observedSec = Date.parse(observedIso) / 1000;
        const cycleEndSec = observedSec + 86_400;
        const cycleEndIso = new Date(cycleEndSec * 1000).toISOString();
        const history = makeHistory(
            observedIso,
            [{ tariffName: 'Utility', periodName: 'Peak', netGridKwh: 10, buyRate: 0.3, sellRate: 0.04 }],
            [
                {
                    start: observedIso,
                    end: cycleEndIso,
                    periodKey: 'Peak',
                    name: 'Peak',
                    buyRate: 0.3,
                    sellRate: 0.04,
                    tariffName: 'Utility',
                    periodName: 'Peak',
                },
            ],
        );
        const forecast = [{ periodStart: observedSec, periodEnd: cycleEndSec, powerKw: 3 }];

        // 45 min after observedThrough (40 min after observed interval start): fails without grid history (>30m),
        // passes with grid history (<=60m).
        const at45m = observedSec + 45 * 60;
        const withoutHistory = await evaluateBillOutlookWasm({
            history,
            context: { timeZone: 'UTC', slots: makeSlots(null), asOf: at45m },
            forecast,
            nowSec: at45m,
            cycleEndSec,
        });
        expect(withoutHistory.points).toEqual([]);
        expect(withoutHistory.bestShift).toBeNull();

        const withHistory = await evaluateBillOutlookWasm({
            history,
            context: { timeZone: 'UTC', slots: makeSlots(1), asOf: at45m },
            forecast,
            nowSec: at45m,
            cycleEndSec,
        });
        expect(withHistory.points.length).toBeGreaterThanOrEqual(2);

        // 70 min after observedThrough (65 min after observed interval start): exceeds 60-minute limit too.
        const at70m = observedSec + 70 * 60;
        const staleWithHistory = await evaluateBillOutlookWasm({
            history,
            context: { timeZone: 'UTC', slots: makeSlots(1), asOf: at70m },
            forecast,
            nowSec: at70m,
            cycleEndSec,
        });
        expect(staleWithHistory.points).toEqual([]);
    });

    it.runIf(shouldTestWasm)('returns empty when history is incomplete or context is stale', async () => {
        const nowIso = '2026-06-15T12:00:00.000Z';
        const nowSec = Date.parse(nowIso) / 1000;
        const cycleEndSec = nowSec + 86_400;
        const cycleEndIso = new Date(cycleEndSec * 1000).toISOString();
        const timeline: MobileBillOutlook['tariffTimeline'] = [
            {
                start: nowIso,
                end: cycleEndIso,
                periodKey: 'Peak',
                name: 'Peak',
                buyRate: 0.3,
                sellRate: 0.04,
                tariffName: 'Utility',
                periodName: 'Peak',
            },
        ];

        const incomplete = await evaluateBillOutlookWasm({
            history: makeHistory(nowIso, [], timeline, false),
            context: { timeZone: 'UTC', slots: makeSlots(1), asOf: nowSec },
            nowSec,
            cycleEndSec,
        });
        expect(incomplete.points).toEqual([]);

        const staleContext = await evaluateBillOutlookWasm({
            history: makeHistory(nowIso, [], timeline, true),
            context: { timeZone: 'UTC', slots: makeSlots(1), asOf: nowSec - 90_000 },
            nowSec,
            cycleEndSec,
        });
        expect(staleContext.points).toEqual([]);
    });

    it.runIf(shouldTestWasm)('emits exact site-local midnight points across spring and fall DST', async () => {
        // Spring forward: 2026-03-08 02:00 PST -> 03:00 PDT in America/Los_Angeles.
        const springObservedIso = '2026-03-08T08:10:00.000Z';
        const springObservedSec = Date.parse(springObservedIso) / 1000;
        const springCycleEndIso = '2026-03-10T07:00:00.000Z';
        const springCycleEndSec = Date.parse(springCycleEndIso) / 1000;
        const springResult = await evaluateBillOutlookWasm({
            history: makeHistory(
                springObservedIso,
                [{ tariffName: 'Utility', periodName: 'Peak', netGridKwh: 5, buyRate: 0.3, sellRate: 0.04 }],
                [
                    {
                        start: springObservedIso,
                        end: springCycleEndIso,
                        periodKey: 'Peak',
                        name: 'Peak',
                        buyRate: 0.3,
                        sellRate: 0.04,
                        tariffName: 'Utility',
                        periodName: 'Peak',
                    },
                ],
            ),
            context: { timeZone: 'America/Los_Angeles', slots: makeSlots(-1), asOf: springObservedSec },
            nowSec: springObservedSec,
            cycleEndSec: springCycleEndSec,
        });
        expect(springResult.points.map(point => point.date)).toEqual([
            springObservedIso,
            '2026-03-09T07:00:00.000Z',
            springCycleEndIso,
        ]);

        // Fall back: 2026-11-01 02:00 PDT -> 01:00 PST in America/Los_Angeles.
        const fallObservedIso = '2026-11-01T07:10:00.000Z';
        const fallObservedSec = Date.parse(fallObservedIso) / 1000;
        const fallCycleEndIso = '2026-11-03T08:00:00.000Z';
        const fallCycleEndSec = Date.parse(fallCycleEndIso) / 1000;
        const fallResult = await evaluateBillOutlookWasm({
            history: makeHistory(
                fallObservedIso,
                [{ tariffName: 'Utility', periodName: 'Peak', netGridKwh: 5, buyRate: 0.3, sellRate: 0.04 }],
                [
                    {
                        start: fallObservedIso,
                        end: fallCycleEndIso,
                        periodKey: 'Peak',
                        name: 'Peak',
                        buyRate: 0.3,
                        sellRate: 0.04,
                        tariffName: 'Utility',
                        periodName: 'Peak',
                    },
                ],
            ),
            context: { timeZone: 'America/Los_Angeles', slots: makeSlots(-1), asOf: fallObservedSec },
            nowSec: fallObservedSec,
            cycleEndSec: fallCycleEndSec,
        });
        expect(fallResult.points.map(point => point.date)).toEqual([
            fallObservedIso,
            '2026-11-02T08:00:00.000Z',
            fallCycleEndIso,
        ]);
    });

    it.runIf(shouldTestWasm)('computes bestShift respecting the $0.25 threshold and same-plan rule', async () => {
        const nowIso = '2026-06-15T12:00:00.000Z';
        const nowSec = Date.parse(nowIso) / 1000;
        const midIso = new Date((nowSec + 3600) * 1000).toISOString();
        const cycleEndSec = nowSec + 7200;
        const cycleEndIso = new Date(cycleEndSec * 1000).toISOString();

        const evaluateShift = async (
            cushionKwh: number,
            gapBuyRate: number,
            gapTariffName = 'PlanA',
        ): Promise<BillOutlookEvaluateInput['history'] extends never ? never : Awaited<ReturnType<typeof evaluateBillOutlookWasm>>> => {
            return evaluateBillOutlookWasm({
                history: makeHistory(
                    nowIso,
                    [
                        {
                            tariffName: 'PlanA',
                            periodName: 'Off-Peak',
                            netGridKwh: -cushionKwh,
                            buyRate: 0.15,
                            sellRate: 0.05,
                        },
                        {
                            tariffName: gapTariffName,
                            periodName: 'Peak',
                            netGridKwh: 10,
                            buyRate: gapBuyRate,
                            sellRate: 0.05,
                        },
                    ],
                    [
                        {
                            start: nowIso,
                            end: midIso,
                            periodKey: 'Off-Peak',
                            name: 'Off-Peak',
                            buyRate: 0.15,
                            sellRate: 0.05,
                            tariffName: 'PlanA',
                            periodName: 'Off-Peak',
                        },
                        {
                            start: midIso,
                            end: cycleEndIso,
                            periodKey: 'Peak',
                            name: 'Peak',
                            buyRate: gapBuyRate,
                            sellRate: 0.05,
                            tariffName: gapTariffName,
                            periodName: 'Peak',
                        },
                    ],
                ),
                context: { timeZone: 'UTC', slots: makeSlots(0), asOf: nowSec },
                nowSec,
                cycleEndSec,
            });
        };

        // 1 kWh * (0.20 - 0.05) = $0.15 < $0.25 => null
        const belowThreshold = await evaluateShift(1, 0.2);
        expect(belowThreshold.bestShift).toBeNull();

        // 1 kWh * (0.30 - 0.05) = $0.25 >= $0.25 => recommends shift
        const atThreshold = await evaluateShift(1, 0.3);
        expect(atThreshold.bestShift).not.toBeNull();
        expect(atThreshold.bestShift!.energyKwh).toBeCloseTo(1, 6);
        expect(atThreshold.bestShift!.savings).toBeCloseTo(0.25, 6);
        expect(atThreshold.bestShift!.cushion.periodName).toBe('Off-Peak');
        expect(atThreshold.bestShift!.gap.periodName).toBe('Peak');

        // Different plans ('PlanA' vs 'PlanB') => cannot shift across plans
        const differentPlans = await evaluateShift(5, 0.55, 'PlanB');
        expect(differentPlans.bestShift).toBeNull();
    });
});
