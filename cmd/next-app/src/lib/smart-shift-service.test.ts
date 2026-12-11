import { describe, expect, it, vi } from 'vitest';
import { evaluateSmartShiftForSite } from './smart-shift-service';
import type { SiteLoadProfile } from './smart-shift-jobs';
import { MOBILE_DASHBOARD_CONTRACT_VERSION } from './mobile-dashboard-contract';

const baseNow = new Date('2026-11-28T16:00:00Z'); // 10:00 AM America/Chicago (Peak or Off-Peak)

function makeJobs(overrides: Partial<SiteLoadProfile>[] = []): SiteLoadProfile[] {
    const defaults: SiteLoadProfile[] = [
        {
            id: 'car',
            name: 'Charge the car',
            kind: 'car',
            energyKwh: 20,
            durationHours: 2,
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 40,
                targetStateOfCharge: 70,
                chargingLevel: 'level2',
            },
            size: null,
            actionVerb: null,
            symbol: null,
            sortOrder: 0,
            isSelected: true,
            isLastEv: true,
        },
    ];
    if (overrides.length === 0) return defaults;
    return overrides.map((o, idx) => ({ ...defaults[0], ...o, id: o.id ?? `job-${idx}` }));
}

function makeTiming(opts?: { peakBank?: number; offPeakBank?: number; planChange?: boolean }) {
    const peakBank = opts?.peakBank ?? -5;
    const offPeakBank = opts?.offPeakBank ?? 25;
    const t0 = new Date('2026-11-28T15:00:00Z').toISOString();
    const t1 = new Date('2026-11-28T18:00:00Z').toISOString();
    const t2 = new Date('2026-11-29T00:00:00Z').toISOString();
    const t3 = new Date('2026-11-30T18:00:00Z').toISOString();
    return {
        hasTariff: true,
        hasCycleData: true,
        activeIsCheapest: false,
        periods: [
            {
                name: 'PEAK',
                marginalCost: 0.4,
                basis: 'buyRate',
                cycleNetExportKwh: peakBank,
                isActive: true,
                nextStartPhrase: null,
                buyRate: 0.4,
                sellRate: 0.04,
            },
            {
                name: 'OFF_PEAK',
                marginalCost: 0.04,
                basis: 'sellRate',
                cycleNetExportKwh: offPeakBank,
                isActive: false,
                nextStartPhrase: 'at 12:00 PM',
                buyRate: 0.12,
                sellRate: 0.04,
            },
        ],
        pricingPeriods: [
            {
                name: 'PEAK',
                marginalCost: 0.4,
                basis: 'buyRate',
                cycleNetExportKwh: peakBank,
                isActive: true,
                nextStartPhrase: null,
                buyRate: 0.4,
                sellRate: 0.04,
            },
            {
                name: 'OFF_PEAK',
                marginalCost: 0.04,
                basis: 'sellRate',
                cycleNetExportKwh: offPeakBank,
                isActive: false,
                nextStartPhrase: 'at 12:00 PM',
                buyRate: 0.12,
                sellRate: 0.04,
            },
        ],
        tariffTimeline: [
            { start: t0, end: t1, periodKey: 'PEAK', name: 'PEAK', buyRate: 0.4, sellRate: 0.04 },
            { start: t1, end: t2, periodKey: 'OFF_PEAK', name: 'OFF_PEAK', buyRate: 0.12, sellRate: 0.04,
                tariffName: opts?.planChange ? 'Previous plan' : undefined },
            { start: t2, end: t3, periodKey: 'OFF_PEAK', name: 'OFF_PEAK', buyRate: 0.12, sellRate: 0.04,
                tariffName: opts?.planChange ? 'New plan' : undefined },
        ],
        nextCheaper: { name: 'OFF_PEAK', marginalCost: 0.04, phrase: 'at 12:00 PM' },
        nextCheaperPhrase: 'at 12:00 PM',
        nextStartPhraseByKey: { OFF_PEAK: 'at 12:00 PM' },
    };
}

describe('smart-shift-service Wasm integration', () => {
    it('returns no-jobs without calling Wasm when jobs list is empty', async () => {
        const evalSpy = vi.fn();
        const res = await evaluateSmartShiftForSite('s1', {
            now: baseNow,
            site: { id: 's1', name: 'Home', timezone: 'America/Chicago', tariffs: [{ id: 1 } as never] },
            deps: {
                jobsRepo: { listOrSeed: async () => [] },
                readBilling: async () => ({
                    status: 'current',
                    energyDataThrough: baseNow,
                    summary: {
                        version: MOBILE_DASHBOARD_CONTRACT_VERSION,
                        site: { id: 's1', name: 'Home', timezone: 'America/Chicago' },
                        currentBill: {
                            status: 'complete',
                            estimatedCost: 10,
                            currency: 'USD',
                            cycleStart: '2026-11-01T06:00:00Z',
                            cycleEnd: '2026-12-01T06:00:00Z',
                            periods: [],
                        },
                        loadTiming: makeTiming() as never,
                        sources: { calculatedAt: baseNow.toISOString(), energyDataThrough: baseNow.toISOString() },
                    },
                }),
                loadPattern: async () => ({
                    computedAt: baseNow.toISOString(),
                    pattern: { availability: 'insufficient-history', slots: [], gridHistory: { completeDays: 0, slotCount: 0 } } as never,
                }),
                getForecast: async () => ({ status: 'none' }),
                evaluateWasm: evalSpy,
            },
        });
        expect(res?.state).toBe('no-jobs');
        expect(evalSpy).not.toHaveBeenCalled();
    });

    it('uses a billing read the caller already started instead of reading the bill again', async () => {
        const readBilling = vi.fn();
        const billing = Promise.resolve({
            status: 'current' as const,
            energyDataThrough: baseNow,
            summary: {
                version: MOBILE_DASHBOARD_CONTRACT_VERSION,
                site: { id: 's1', name: 'Home', timezone: 'America/Chicago' },
                currentBill: {
                    status: 'complete' as const,
                    estimatedCost: 10,
                    currency: 'EUR',
                    cycleStart: '2026-11-01T06:00:00Z',
                    cycleEnd: '2026-12-01T06:00:00Z',
                    periods: [],
                },
                loadTiming: makeTiming() as never,
                sources: { calculatedAt: baseNow.toISOString(), energyDataThrough: baseNow.toISOString() },
            },
        });
        const res = await evaluateSmartShiftForSite('s1', {
            now: baseNow,
            site: { id: 's1', name: 'Home', timezone: 'America/Chicago', tariffs: [{ id: 1 } as never] },
            billing,
            deps: {
                jobsRepo: { listOrSeed: async () => [] },
                readBilling,
                loadPattern: async () => ({
                    computedAt: baseNow.toISOString(),
                    pattern: { availability: 'insufficient-history', slots: [], gridHistory: { completeDays: 0, slotCount: 0 } } as never,
                }),
                getForecast: async () => ({ status: 'none' }),
            },
        });
        expect(readBilling).not.toHaveBeenCalled();
        expect(res?.currencyCode).toBe('EUR');
    });

    it('distinguishes missingTariff vs incompleteBalance when loadTiming is null', async () => {
        const baseDeps = {
            jobsRepo: { listOrSeed: async () => makeJobs() },
            loadPattern: async () => ({
                computedAt: baseNow.toISOString(),
                pattern: { availability: 'insufficient-history', slots: [], gridHistory: { completeDays: 0, slotCount: 0 } } as never,
            }),
            getForecast: async () => ({ status: 'none' as const }),
        };

        const missingTariff = await evaluateSmartShiftForSite('s1', {
            now: baseNow,
            site: { id: 's1', name: 'Home', timezone: 'America/Chicago', tariffs: [] },
            deps: {
                ...baseDeps,
                readBilling: async () => ({
                    status: 'current',
                    energyDataThrough: baseNow,
                    summary: {
                        version: MOBILE_DASHBOARD_CONTRACT_VERSION,
                        site: { id: 's1', name: 'Home', timezone: 'America/Chicago' },
                        currentBill: {
                            status: 'complete',
                            estimatedCost: 10,
                            currency: 'USD',
                            cycleStart: '2026-11-01T06:00:00Z',
                            cycleEnd: '2026-12-01T06:00:00Z',
                            periods: [],
                        },
                        loadTiming: null,
                        sources: { calculatedAt: baseNow.toISOString(), energyDataThrough: baseNow.toISOString() },
                    },
                }),
            },
        });
        expect(missingTariff?.state).toBe('unavailable');
        expect(missingTariff?.unavailableReason).toBe('missingTariff');

        const incomplete = await evaluateSmartShiftForSite('s1', {
            now: baseNow,
            site: { id: 's1', name: 'Home', timezone: 'America/Chicago', tariffs: [{ id: 1 } as never] },
            deps: {
                ...baseDeps,
                readBilling: async () => ({
                    status: 'current',
                    energyDataThrough: baseNow,
                    summary: {
                        version: MOBILE_DASHBOARD_CONTRACT_VERSION,
                        site: { id: 's1', name: 'Home', timezone: 'America/Chicago' },
                        currentBill: {
                            status: 'incomplete-attribution',
                            estimatedCost: null,
                            currency: 'USD',
                            cycleStart: '2026-11-01T06:00:00Z',
                            cycleEnd: '2026-12-01T06:00:00Z',
                            periods: [],
                        },
                        loadTiming: null,
                        sources: { calculatedAt: baseNow.toISOString(), energyDataThrough: baseNow.toISOString() },
                    },
                }),
            },
        });
        expect(incomplete?.state).toBe('unavailable');
        expect(incomplete?.unavailableReason).toBe('incompleteBalance');
    });

    it.each([false, true])('evaluates real Wasm with plan change = %s', async (planChange) => {
        const jobs = makeJobs([
            {
                id: 'car-ready',
                name: 'Charge the car',
                kind: 'car',
                energyKwh: 20,
                durationHours: 2,
                carSettings: {
                    capacityKwh: 60,
                    initialStateOfCharge: 40,
                    targetStateOfCharge: 70,
                    chargingLevel: 'level2',
                },
            },
            {
                id: 'car-full',
                name: 'Full car',
                kind: 'car',
                energyKwh: 36,
                durationHours: 4,
                carSettings: {
                    capacityKwh: 60,
                    initialStateOfCharge: 80,
                    targetStateOfCharge: 80,
                    chargingLevel: 'level2',
                },
            },
            {
                id: 'too-long',
                name: 'Huge job',
                kind: 'custom',
                energyKwh: 200,
                durationHours: 100,
                carSettings: null,
            },
        ]);

        const res = await evaluateSmartShiftForSite('s1', {
            now: baseNow,
            site: { id: 's1', name: 'Home', timezone: 'America/Chicago', tariffs: [{ id: 1 } as never] },
            deps: {
                jobsRepo: { listOrSeed: async () => jobs },
                readBilling: async () => ({
                    status: 'current',
                    energyDataThrough: baseNow,
                    summary: {
                        version: MOBILE_DASHBOARD_CONTRACT_VERSION,
                        site: { id: 's1', name: 'Home', timezone: 'America/Chicago' },
                        currentBill: {
                            status: 'complete',
                            estimatedCost: 10,
                            currency: 'USD',
                            cycleStart: '2026-11-01T06:00:00Z',
                            cycleEnd: '2026-12-01T06:00:00Z',
                            periods: [],
                        },
                        loadTiming: makeTiming({ planChange }) as never,
                        sources: { calculatedAt: baseNow.toISOString(), energyDataThrough: baseNow.toISOString() },
                    },
                }),
                loadPattern: async () => ({
                    computedAt: baseNow.toISOString(),
                    pattern: { availability: 'insufficient-history', slots: [], gridHistory: { completeDays: 0, slotCount: 0 } } as never,
                }),
                getForecast: async () => ({ status: 'none' }),
            },
        });

        expect(res?.state).toBe('ready');
        expect(res?.usesSolar).toBe(false);
        expect(res?.solarAttribution).toBeNull();
        expect(res?.timing?.tariffTimeline[0].start).toBe(Math.floor(Date.parse('2026-11-28T15:00:00Z') / 1000));

        const readyEval = res?.evaluations.find(e => e.profileId === 'car-ready');
        expect(readyEval?.projection).toBe('flat');
        if (planChange) {
            expect(readyEval?.comparison?.projectionEndsAtRateChange).toBe(true);
            expect(readyEval?.comparison?.projectionEnd).toBe(Date.parse('2026-11-29T00:00:00Z') / 1000);
        }
        expect(readyEval?.comparison?.savings).toBeGreaterThan(0);

        const fullEval = res?.evaluations.find(e => e.profileId === 'car-full');
        expect(fullEval?.unavailableReason).toBe('noEnergyNeeded');

        const tooLongEval = res?.evaluations.find(e => e.profileId === 'too-long');
        expect(tooLongEval?.unavailableReason).toBe('noFittingRun');
    });
});

describe('smart-shift-service job pick', () => {
    async function selectedJobIdFor(jobPick?: string | null) {
        const jobs = makeJobs([
            { id: 'a', isSelected: false },
            { id: 'b', isSelected: true },
        ]);
        const res = await evaluateSmartShiftForSite('s1', {
            now: baseNow,
            jobPick,
            site: { id: 's1', name: 'Home', timezone: 'America/Chicago', tariffs: [] },
            deps: {
                jobsRepo: { listOrSeed: async () => jobs },
                readBilling: async () => ({
                    status: 'current',
                    energyDataThrough: baseNow,
                    summary: {
                        version: MOBILE_DASHBOARD_CONTRACT_VERSION,
                        site: { id: 's1', name: 'Home', timezone: 'America/Chicago' },
                        currentBill: {
                            status: 'complete',
                            estimatedCost: 10,
                            currency: 'USD',
                            cycleStart: '2026-11-01T06:00:00Z',
                            cycleEnd: '2026-12-01T06:00:00Z',
                            periods: [],
                        },
                        loadTiming: null,
                        sources: { calculatedAt: baseNow.toISOString(), energyDataThrough: baseNow.toISOString() },
                    },
                }),
                loadPattern: async () => ({
                    computedAt: baseNow.toISOString(),
                    pattern: { availability: 'insufficient-history', slots: [], gridHistory: { completeDays: 0, slotCount: 0 } } as never,
                }),
                getForecast: async () => ({ status: 'none' as const }),
            },
        });
        return res?.selectedJobId;
    }

    it('ignores the shared isSelected column and defaults to the first job', async () => {
        expect(await selectedJobIdFor()).toBe('a');
    });

    it('uses the caller job pick when that job exists', async () => {
        expect(await selectedJobIdFor('b')).toBe('b');
    });

    it('falls back to the first job when the pick is gone', async () => {
        expect(await selectedJobIdFor('gone')).toBe('a');
    });
});
