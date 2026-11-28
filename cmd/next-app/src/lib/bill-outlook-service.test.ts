import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadPatternMock, evaluateWasmMock } = vi.hoisted(() => ({
    loadPatternMock: vi.fn(),
    evaluateWasmMock: vi.fn(),
}));

vi.mock('./household-pattern-service', async (importActual) => {
    const actual = await importActual<typeof import('./household-pattern-service')>();
    return {
        ...actual,
        loadHouseholdPatternForSite: loadPatternMock,
    };
});

vi.mock('./bill-outlook-wasm', () => ({
    evaluateBillOutlookWasm: evaluateWasmMock,
}));

import { loadBillOutlookViewModel } from './bill-outlook-service';
import type { HouseholdPattern } from './household-pattern-cache';
import type { MobileBillSummary } from './mobile-dashboard-contract';

function makePattern(availability: 'available' | 'unavailable'): HouseholdPattern {
    return {
        availability,
        unavailableReason: availability === 'unavailable' ? 'insufficient-history' : undefined,
        usableDayCount: availability === 'available' ? 14 : 2,
        historyStart: '2026-11-12T06:00:00.000Z',
        historyEnd: '2026-11-26T06:00:00.000Z',
        gridHistory: {
            usableDayCount: availability === 'available' ? 28 : 2,
            historyStart: '2026-10-29T05:00:00.000Z',
            historyEnd: '2026-11-26T06:00:00.000Z',
        },
        slots: [
            {
                localMinute: 0,
                homeKw: 0.8,
                batteryNetChargeKw: 0,
                sampleCount: 14,
                coverage: 1,
                gridNetExportKw: -0.8,
                cautiousGridNetExportKw: -0.9,
                solarKw: 0,
            },
        ],
    };
}

function makeSummary(overrides: Partial<MobileBillSummary> = {}): MobileBillSummary {
    return {
        version: 1,
        site: { id: 'site-1', name: 'Home', timezone: 'America/Chicago' },
        currentBill: {
            status: 'complete',
            estimatedCost: 42.5,
            currency: 'USD',
            cycleStart: '2026-11-01T05:00:00.000Z',
            cycleEnd: '2026-12-01T06:00:00.000Z',
            periods: [{ tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 12, cost: 4.5 }],
        },
        outlook: {
            points: [
                {
                    date: '2026-11-26T06:00:00.000Z',
                    buckets: [],
                    complete: true,
                    estimatedCost: 42.5,
                    periods: [{ tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 12 }],
                },
            ],
            observedThrough: '2026-11-26T17:55:00.000Z',
            complete: true,
            tariffTimeline: [
                {
                    start: '2026-11-26T17:55:00.000Z',
                    end: '2026-12-01T06:00:00.000Z',
                    periodKey: 't1|PEAK',
                    name: 'PEAK',
                    buyRate: 0.34,
                    sellRate: -0.04,
                    tariffName: 'Standard',
                    periodName: 'PEAK',
                },
            ],
        },
        sources: {
            calculatedAt: '2026-11-26T18:00:00.000Z',
            energyDataThrough: '2026-11-26T17:55:00.000Z',
        },
        ...overrides,
    };
}

describe('bill-outlook-service', () => {
    const site = { id: 'site-1', name: 'Home', timezone: 'America/Chicago' };
    const now = new Date('2026-11-26T18:00:00.000Z');

    beforeEach(() => {
        vi.clearAllMocks();
        loadPatternMock.mockResolvedValue({
            pattern: makePattern('available'),
            computedAt: '2026-11-26T12:00:00.000Z',
        });
        evaluateWasmMock.mockResolvedValue({
            points: [
                {
                    date: '2026-11-26T17:55:00.000Z',
                    buckets: [],
                    complete: true,
                    estimatedCost: 42.5,
                    periods: [{ tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 12 }],
                },
                {
                    date: '2026-12-01T06:00:00.000Z',
                    buckets: [],
                    complete: true,
                    estimatedCost: 68.4,
                    periods: [{ tariffName: 'Standard', periodName: 'PEAK', netGridKwh: 20 }],
                },
            ],
            usesSolar: false,
            usesHistory: true,
            bestShift: null,
        });
    });

    it('gates when currentBill.status is incomplete-attribution', async () => {
        const summary = makeSummary({
            currentBill: {
                ...makeSummary().currentBill,
                status: 'incomplete-attribution',
                estimatedCost: null,
            },
        });
        const model = await loadBillOutlookViewModel({ site, summary, now });
        expect(model.isIncompleteAttribution).toBe(true);
        expect(model.projectedPoints).toEqual([]);
        expect(loadPatternMock).not.toHaveBeenCalled();
        expect(evaluateWasmMock).not.toHaveBeenCalled();
    });

    it('gates when HouseholdPattern is unavailable', async () => {
        loadPatternMock.mockResolvedValue({
            pattern: makePattern('unavailable'),
            computedAt: '2026-11-26T12:00:00.000Z',
        });
        const model = await loadBillOutlookViewModel({ site, summary: makeSummary(), now });
        expect(model.isCompleteHistory).toBe(true);
        expect(model.projectedPoints).toEqual([]);
        expect(evaluateWasmMock).not.toHaveBeenCalled();
    });

    it('maps ISO timestamps to epoch seconds and passes optional solar forecast through', async () => {
        evaluateWasmMock.mockResolvedValue({
            points: [],
            usesSolar: true,
            usesHistory: false,
            bestShift: null,
        });
        const solarForecast = {
            intervals: [{ periodStart: 1_795_716_000, periodEnd: 1_795_717_800, powerKw: 2.5 }],
            attribution: { label: 'Open-Meteo', url: 'https://open-meteo.com' },
        };

        const model = await loadBillOutlookViewModel({
            site,
            summary: makeSummary(),
            solarForecast,
            now,
        });

        expect(evaluateWasmMock).toHaveBeenCalledTimes(1);
        const call = evaluateWasmMock.mock.calls[0][0];
        expect(call.nowSec).toBe(Math.floor(now.getTime() / 1000));
        expect(call.cycleEndSec).toBe(Math.floor(Date.parse('2026-12-01T06:00:00.000Z') / 1000));
        expect(call.context.asOf).toBe(Math.floor(Date.parse('2026-11-26T12:00:00.000Z') / 1000));
        expect(call.forecast).toEqual(solarForecast.intervals);
        expect(model.usesSolar).toBe(true);
        expect(model.solarAttribution).toEqual(solarForecast.attribution);
    });
});
