import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateBillOutlookWasm } from './bill-outlook-wasm';
import type { MobileBillOutlook } from './mobile-dashboard-contract';
import type { SmartShiftPlanningSlotDTO } from './smart-shift-wasm';

const shouldTestWasm = Boolean(process.env.CI) || existsSync('wasm/pwusage-core.wasm');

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

// Bridge contract only: BillOutlookTests.swift covers the projection rules natively.
describe('Bill Outlook Wasm evaluation', () => {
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

    it.runIf(shouldTestWasm)('returns bestShift across the bridge', async () => {
        const nowIso = '2026-06-15T12:00:00.000Z';
        const nowSec = Date.parse(nowIso) / 1000;
        const midIso = new Date((nowSec + 3600) * 1000).toISOString();
        const cycleEndSec = nowSec + 7200;
        const cycleEndIso = new Date(cycleEndSec * 1000).toISOString();

        // 1 kWh × (0.30 − 0.05) = $0.25, the minimum shift.
        const result = await evaluateBillOutlookWasm({
            history: makeHistory(
                nowIso,
                [
                    {
                        tariffName: 'PlanA',
                        periodName: 'Off-Peak',
                        netGridKwh: -1,
                        buyRate: 0.15,
                        sellRate: 0.05,
                    },
                    {
                        tariffName: 'PlanA',
                        periodName: 'Peak',
                        netGridKwh: 10,
                        buyRate: 0.3,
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
                        buyRate: 0.3,
                        sellRate: 0.05,
                        tariffName: 'PlanA',
                        periodName: 'Peak',
                    },
                ],
            ),
            context: { timeZone: 'UTC', slots: makeSlots(0), asOf: nowSec },
            nowSec,
            cycleEndSec,
        });
        expect(result.bestShift).not.toBeNull();
        expect(result.bestShift!.energyKwh).toBeCloseTo(1, 6);
        expect(result.bestShift!.savings).toBeCloseTo(0.25, 6);
        expect(result.bestShift!.cushion.periodName).toBe('Off-Peak');
        expect(result.bestShift!.gap.periodName).toBe('Peak');
    });
});
