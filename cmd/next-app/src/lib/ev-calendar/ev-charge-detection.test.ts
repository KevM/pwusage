import { describe, expect, it } from 'vitest';
import { resolveCarDrivingSettings, type SiteLoadProfile } from '../smart-shift-jobs';
import { computeFinishedDriveDeductions } from './ev-calendar-repo';
import { detectCompletedEvCharge } from './ev-charge-detection';
import { resolveVehicleCurrentSoc, type VehicleCurrentSoc, type VehicleSocSnapshot } from './vehicle-soc-repo';

function makeCar(overrides: Partial<SiteLoadProfile> = {}): SiteLoadProfile {
    return {
        id: 'ioniq5',
        name: 'Ioniq 5',
        kind: 'car',
        energyKwh: 30,
        durationHours: 4,
        sortOrder: 0,
        isSelected: true,
        isLastEv: true,
        carSettings: {
            capacityKwh: 77,
            initialStateOfCharge: 35,
            targetStateOfCharge: 80,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        },
        ...overrides,
    };
}

function makeSeries(startIso: string, wattsBySlot: number[]) {
    const startMs = Date.parse(startIso);
    return wattsBySlot.map((watts, idx) => ({
        timestamp: new Date(startMs + idx * 5 * 60_000),
        // 5-min Wh = watts / 12
        load_power: watts / 12,
    }));
}

describe('detectCompletedEvCharge', () => {
    it('detects a completed Level 2 charge and computes proposed SoC', () => {
        const watts = [
            ...Array(12).fill(500),
            ...Array(48).fill(9500), // +9 kW above 500 W for 4 hours = 36 kWh wall (~32.4 kWh battery = +42%)
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const now = new Date('2026-12-07T06:00:00Z');
        const socByJob = new Map<string, VehicleCurrentSoc>([
            ['ioniq5', { socPct: 35, source: 'estimated_drift', confidence: 'estimated', recordedAt: '2026-12-06T20:00:00Z' }],
        ]);

        const detected = detectCompletedEvCharge({
            rows,
            cars: [makeCar()],
            socByJob,
            dismissedEndedAt: null,
            now,
        });

        expect(detected).not.toBeNull();
        expect(detected!.vehicleJobId).toBe('ioniq5');
        expect(detected!.addedWallKwh).toBeCloseTo(36, 0);
        expect(detected!.estimatedSocPct).toBe(75);
    });

    it('ignores an ongoing charge that has not returned to baseline', () => {
        const watts = [
            ...Array(12).fill(500),
            ...Array(24).fill(9500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const detected = detectCompletedEvCharge({
            rows,
            cars: [makeCar()],
            socByJob: new Map(),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T04:00:00Z'),
        });
        expect(detected).toBeNull();
    });

    it('skips charges already dismissed or superseded by a newer SoC anchor', () => {
        const watts = [
            ...Array(12).fill(500),
            ...Array(24).fill(8500),
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        // Run ends at 03:00Z
        expect(detectCompletedEvCharge({
            rows,
            cars: [makeCar()],
            socByJob: new Map(),
            dismissedEndedAt: new Date('2026-12-07T03:00:00Z'),
            now: new Date('2026-12-07T04:00:00Z'),
        })).toBeNull();

        expect(detectCompletedEvCharge({
            rows,
            cars: [makeCar()],
            socByJob: new Map([
                ['ioniq5', { socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T03:05:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T04:00:00Z'),
        })).toBeNull();
    });

    it('ignores short or small appliance spikes like a dishwasher or dryer', () => {
        const watts = [
            ...Array(12).fill(400),
            ...Array(12).fill(2200), // 1.8 kW delta for 1 hr = 1.8 kWh
            ...Array(6).fill(400),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const detected = detectCompletedEvCharge({
            rows,
            cars: [makeCar()],
            socByJob: new Map(),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T03:00:00Z'),
        });
        expect(detected).toBeNull();
    });

    it('does not suppress charge detection when only an estimated_drift snapshot is newer', () => {
        const watts = [
            ...Array(12).fill(500),
            ...Array(24).fill(8500),
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts); // ends 03:00Z
        const detected = detectCompletedEvCharge({
            rows,
            cars: [makeCar()],
            socByJob: new Map([
                ['ioniq5', { socPct: 38, source: 'estimated_drift', confidence: 'estimated', recordedAt: '2026-12-07T03:30:00Z' }],
            ]),
            confirmedAnchorByJob: new Map([
                ['ioniq5', { recordedAt: '2026-12-06T12:00:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T04:00:00Z'),
        });
        expect(detected).not.toBeNull();
        expect(detected?.vehicleJobId).toBe('ioniq5');
    });

    it('still prompts for a second car when only the primary car was anchored after the charge', () => {
        const watts = [
            ...Array(12).fill(500),
            ...Array(24).fill(8500),
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const carA = makeCar();
        const carB: SiteLoadProfile = {
            ...makeCar(),
            id: 'model-y',
            name: 'Model Y',
            isSelected: false,
            isLastEv: false,
        };
        const detected = detectCompletedEvCharge({
            rows,
            cars: [carA, carB],
            socByJob: new Map([
                ['ioniq5', { socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T03:05:00Z' }],
                ['model-y', { socPct: 40, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T12:00:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T04:00:00Z'),
        });
        expect(detected?.vehicleJobId).toBe('model-y');
        expect(detected?.candidates.map(c => c.vehicleJobId)).toEqual(['model-y']);
    });

    it('applies detected charge energy before clamping the drifted battery trajectory', () => {
        const watts = [
            ...Array(12).fill(500),
            ...Array(36).fill(10500), // 10 kW delta * 3h = 30 wall kWh -> 27 battery kWh (+45% on 60 kWh)
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const car: SiteLoadProfile = {
            ...makeCar(),
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 90, // 30 kWh/day = -50% over 24h
            },
        };
        const detected = detectCompletedEvCharge({
            rows,
            cars: [car],
            socByJob: new Map([
                ['ioniq5', { socPct: 0, source: 'estimated_drift', confidence: 'estimated', recordedAt: '2026-12-06T06:00:00Z' }],
            ]),
            rawSnapshotsByJob: new Map([
                ['ioniq5', { id: 1, vehicleJobId: 'ioniq5', socPct: 20, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T06:00:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T06:00:00Z'), // exactly 24h later: 20% - 50% + 45% = 15%
        });
        expect(detected?.estimatedSocPct).toBe(15);
    });

    it('sums multiple unconfirmed charging runs since the last anchor', () => {
        const watts = [
            ...Array(6).fill(500),
            ...Array(12).fill(10500), // 10 kW delta * 1h = 10 wall kWh -> 9 battery kWh (+15%)
            ...Array(12).fill(500), // quiet gap
            ...Array(12).fill(10500), // second 10 wall kWh -> 9 battery kWh (+15%)
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const car: SiteLoadProfile = {
            ...makeCar(),
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 0,
            },
        };
        const detected = detectCompletedEvCharge({
            rows,
            cars: [car],
            socByJob: new Map([
                ['ioniq5', { socPct: 20, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T23:00:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T06:00:00Z'),
        });
        expect(detected?.addedWallKwh).toBe(20);
        expect(detected?.estimatedSocPct).toBe(50);
    });

    it('integrates only post-anchor energy when a manual anchor straddles a charging run', () => {
        const watts = [
            ...Array(12).fill(500), // 00:00..01:00 quiet
            ...Array(24).fill(6500), // 01:00..03:00 6 kW delta (12 wall kWh total; 6 kWh after 02:00)
            ...Array(6).fill(500), // 03:00..03:30 quiet
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const car: SiteLoadProfile = {
            ...makeCar(),
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 0,
            },
        };
        const detected = detectCompletedEvCharge({
            rows,
            cars: [car],
            socByJob: new Map([
                ['ioniq5', { socPct: 50, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T02:00:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T04:00:00Z'),
        });
        expect(detected?.addedWallKwh).toBe(6);
        expect(detected?.estimatedSocPct).toBe(60); // 50% + (6 * 0.9 / 60 * 100 = 9%) -> snapped 60%
    });

    it('attributes charging runs one at a time when multiple cars are eligible', () => {
        const watts = [
            ...Array(6).fill(500),
            ...Array(12).fill(10500), // Run 1: 10 wall kWh -> +15% on 60 kWh
            ...Array(12).fill(500),
            ...Array(12).fill(10500), // Run 2: 10 wall kWh -> +15% on 60 kWh
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const car1: SiteLoadProfile = {
            ...makeCar(),
            id: 'car-1',
            name: 'Car 1',
            isSelected: true,
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 0,
            },
        };
        const car2: SiteLoadProfile = {
            ...makeCar(),
            id: 'car-2',
            name: 'Car 2',
            isSelected: false,
            carSettings: { ...car1.carSettings! },
        };
        const firstPrompt = detectCompletedEvCharge({
            rows,
            cars: [car1, car2],
            socByJob: new Map([
                ['car-1', { socPct: 20, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T23:00:00Z' }],
                ['car-2', { socPct: 20, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T23:00:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T06:00:00Z'),
        });
        expect(firstPrompt?.addedWallKwh).toBe(10);
        expect(firstPrompt?.candidates).toEqual([
            { vehicleJobId: 'car-1', vehicleName: 'Car 1', estimatedSocPct: 35 },
            { vehicleJobId: 'car-2', vehicleName: 'Car 2', estimatedSocPct: 35 },
        ]);

        // After confirming Run 1 for Car 1, Run 2 remains assignable to BOTH Car 1 (to 50%) and Car 2 (to 35%).
        const secondPrompt = detectCompletedEvCharge({
            rows,
            cars: [car1, car2],
            socByJob: new Map([
                ['car-1', { socPct: 35, source: 'detected_charge', confidence: 'anchored', recordedAt: '2026-12-07T06:00:00Z' }],
                ['car-2', { socPct: 20, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T23:00:00Z' }],
            ]),
            dismissedEndedAt: new Date(firstPrompt!.chargeEndedAt),
            now: new Date('2026-12-07T06:00:00Z'),
        });
        expect(secondPrompt?.addedWallKwh).toBe(10);
        expect(secondPrompt?.candidates).toEqual([
            { vehicleJobId: 'car-1', vehicleName: 'Car 1', estimatedSocPct: 50 },
            { vehicleJobId: 'car-2', vehicleName: 'Car 2', estimatedSocPct: 35 },
        ]);
    });

    it('skips an earlier run already covered by every car anchor on a multi-car site', () => {
        const watts = [
            ...Array(12).fill(500), // 00:00..01:00 quiet
            ...Array(12).fill(10500), // Run 1: 01:00..02:00 (10 wall kWh)
            ...Array(12).fill(500), // 02:00..03:00 quiet
            ...Array(12).fill(10500), // Run 2: 03:00..04:00 (10 wall kWh)
            ...Array(6).fill(500), // 04:00..04:30 quiet
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const car1: SiteLoadProfile = {
            ...makeCar(),
            id: 'car-1',
            name: 'Car 1',
            isSelected: true,
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 0,
            },
        };
        const car2: SiteLoadProfile = {
            ...makeCar(),
            id: 'car-2',
            name: 'Car 2',
            isSelected: false,
            carSettings: { ...car1.carSettings! },
        };
        // Both cars were manually anchored at 02:30 (after Run 1, before Run 2).
        const prompt = detectCompletedEvCharge({
            rows,
            cars: [car1, car2],
            socByJob: new Map([
                ['car-1', { socPct: 40, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T02:30:00Z' }],
                ['car-2', { socPct: 40, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T02:30:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T06:00:00Z'),
        });
        expect(prompt).not.toBeNull();
        expect(prompt?.addedWallKwh).toBe(10);
        expect(prompt?.chargeEndedAt).toBe('2026-12-07T04:00:00.000Z');
        expect(prompt?.candidates).toEqual([
            { vehicleJobId: 'car-1', vehicleName: 'Car 1', estimatedSocPct: 55 },
            { vehicleJobId: 'car-2', vehicleName: 'Car 2', estimatedSocPct: 55 },
        ]);
    });

    it('preserves driving deficits below 0% until an unconfirmed home charge is reconciled', () => {
        // 60 kWh car anchored at 20%, unconfirmed 10 wall-kWh charge (+15%), then 20 wall-kWh trip (-30%):
        // intermediate snapshot clamps display socPct to 0% but keeps unclampedSocPct = -10%,
        // so reconciling the unconfirmed charge suggests 5% (20% - 30% + 15%) rather than 15%.
        const car: SiteLoadProfile = {
            ...makeCar(),
            id: 'car-1',
            name: 'Car 1',
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 0,
            },
        };
        const anchorSnapshot: VehicleSocSnapshot = {
            id: 1,
            vehicleJobId: 'car-1',
            socPct: 20,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: '2026-12-07T00:00:00Z',
        };
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 20,
                driving: resolveCarDrivingSettings(car.carSettings!),
            }],
            latestSnapshots: new Map([['car-1', anchorSnapshot]]),
            latestConfirmedAnchors: new Map([['car-1', anchorSnapshot]]),
            finishedTrips: [{
                eventUidHash: 'trip-1',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T03:00:00Z'),
                endAt: new Date('2026-12-07T05:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-06T00:00:00Z'),
            now: new Date('2026-12-07T06:00:00Z'),
        });
        expect(deductions).toHaveLength(1);
        expect(deductions[0].socPct).toBe(0);
        expect(deductions[0].unclampedSocPct).toBe(-10);

        const driftSnapshot: VehicleSocSnapshot = {
            id: 2,
            vehicleJobId: 'car-1',
            socPct: deductions[0].socPct,
            unclampedSocPct: deductions[0].unclampedSocPct,
            source: 'estimated_drift',
            confidence: 'estimated',
            recordedAt: deductions[0].recordedAt.toISOString(),
        };
        const watts = [
            ...Array(6).fill(500),
            ...Array(12).fill(10500), // 10 wall-kWh unconfirmed charge (01:30..02:30)
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T01:00:00Z', watts);
        const prompt = detectCompletedEvCharge({
            rows,
            cars: [car],
            socByJob: new Map([
                ['car-1', { socPct: 0, source: 'estimated_drift', confidence: 'estimated', recordedAt: driftSnapshot.recordedAt }],
            ]),
            confirmedAnchorByJob: new Map([
                ['car-1', { recordedAt: anchorSnapshot.recordedAt, source: anchorSnapshot.source }],
            ]),
            rawSnapshotsByJob: new Map([['car-1', driftSnapshot]]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T06:00:00Z'),
        });
        expect(prompt).not.toBeNull();
        expect(prompt?.addedWallKwh).toBe(10);
        expect(prompt?.estimatedSocPct).toBe(5);
    });

    it('keeps per-run attribution on a multi-car site even when only one car remains eligible', () => {
        const watts = [
            ...Array(6).fill(500),
            ...Array(12).fill(10500), // Run 1 (00:30..01:30): 10 wall-kWh for car A
            ...Array(12).fill(500),
            ...Array(12).fill(10500), // Run 2 (02:30..03:30): 10 wall-kWh for car B
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const carA: SiteLoadProfile = {
            ...makeCar(),
            id: 'car-a',
            name: 'Car A',
            isSelected: true,
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 0,
            },
        };
        const carB: SiteLoadProfile = {
            ...makeCar(),
            id: 'car-b',
            name: 'Car B',
            isSelected: false,
            carSettings: { ...carA.carSettings! },
        };
        // Car B was manually updated to 35% after Run 2, leaving only Car A eligible.
        // Run 1 and Run 2 must still be prompted one run at a time (10 kWh -> 35%, not 20 kWh -> 50%).
        const prompt = detectCompletedEvCharge({
            rows,
            cars: [carA, carB],
            socByJob: new Map([
                ['car-a', { socPct: 20, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T23:00:00Z' }],
                ['car-b', { socPct: 35, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T04:00:00Z' }],
            ]),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T06:00:00Z'),
        });
        expect(prompt).not.toBeNull();
        expect(prompt?.addedWallKwh).toBe(10);
        expect(prompt?.candidates).toEqual([
            { vehicleJobId: 'car-a', vehicleName: 'Car A', estimatedSocPct: 35 },
        ]);
    });

    it('preserves the fallback charge anchor across unrelated job edits when no snapshot exists', () => {
        // Car created before the overnight 01:00..03:00 18 kWh charge; target/name edited at 03:30
        // (advancing `updatedAt` without writing a `VehicleSocSnapshot`). The 03:00 run must still be detected.
        const watts = [
            ...Array(12).fill(500),  // 00:00..01:00 quiet
            ...Array(24).fill(9500), // 01:00..03:00 9 kW delta * 2h = 18 wall kWh
            ...Array(12).fill(500),  // 03:00..04:00 quiet
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const car: SiteLoadProfile = {
            ...makeCar({
                createdAt: '2026-12-06T12:00:00Z',
                updatedAt: '2026-12-07T03:30:00Z',
            }),
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 90,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 0,
            },
        };
        const now = new Date('2026-12-07T04:00:00Z');
        const resolved = resolveVehicleCurrentSoc(car, null, now);
        expect(resolved.recordedAt).toBe('2026-12-06T12:00:00Z');

        const detected = detectCompletedEvCharge({
            rows,
            cars: [car],
            socByJob: new Map([[car.id, resolved]]),
            dismissedEndedAt: null,
            now,
        });
        expect(detected).not.toBeNull();
        expect(detected?.addedWallKwh).toBe(18);
        expect(detected?.estimatedSocPct).toBe(45);
    });

    it('preserves unclamped driving deficit across partial multi-car charge confirmations', () => {
        // 60 kWh car at 20%, two 10 wall-kWh runs (+15% each), plus a 30 wall-kWh trip (-45%).
        // Raw unclamped balance before charges is -25%. Confirming Run 1 yields 0% (unclamped -10%),
        // and confirming Run 2 against that snapshot yields 5% (-10% + 15%), not 15%.
        const watts = [
            ...Array(6).fill(500),   // 00:00..00:30 quiet
            ...Array(12).fill(10500), // 00:30..01:30 Run 1: 10 wall kWh
            ...Array(12).fill(500),  // 01:30..02:30 quiet
            ...Array(12).fill(10500), // 02:30..03:30 Run 2: 10 wall kWh
            ...Array(6).fill(500),   // 03:30..04:00 quiet
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const carA: SiteLoadProfile = {
            ...makeCar({ id: 'car-a', name: 'Car A' }),
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
                efficiencyMiPerKwh: 3,
                chargingEfficiency: 0.9,
                dailyBaselineMiles: 0,
            },
        };
        const carB: SiteLoadProfile = {
            ...makeCar({ id: 'car-b', name: 'Car B', isSelected: false }),
            carSettings: { ...carA.carSettings! },
        };
        const now = new Date('2026-12-07T18:00:00Z');
        const initialDrift: VehicleSocSnapshot = {
            id: 10,
            vehicleJobId: 'car-a',
            socPct: 0,
            unclampedSocPct: -25,
            source: 'estimated_drift',
            confidence: 'estimated',
            recordedAt: '2026-12-07T12:00:00Z',
        };
        const run1 = detectCompletedEvCharge({
            rows,
            cars: [carA, carB],
            socByJob: new Map([
                ['car-a', { socPct: 0, source: 'estimated_drift', confidence: 'estimated', recordedAt: '2026-12-07T12:00:00Z' }],
                ['car-b', { socPct: 20, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T23:00:00Z' }],
            ]),
            rawSnapshotsByJob: new Map([['car-a', initialDrift]]),
            confirmedAnchorByJob: new Map([
                ['car-a', { source: 'manual', recordedAt: '2026-12-06T23:00:00Z' }],
            ]),
            dismissedEndedAt: null,
            now,
        });
        const carACand1 = run1?.candidates.find(c => c.vehicleJobId === 'car-a');
        expect(carACand1?.estimatedSocPct).toBe(0);
        expect(carACand1?.unclampedSocPct).toBe(-10);

        const afterRun1Snap: VehicleSocSnapshot = {
            id: 11,
            vehicleJobId: 'car-a',
            socPct: carACand1!.estimatedSocPct,
            unclampedSocPct: carACand1!.unclampedSocPct ?? null,
            source: 'detected_charge',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const run2 = detectCompletedEvCharge({
            rows,
            cars: [carA, carB],
            socByJob: new Map([
                ['car-a', { socPct: 0, source: 'detected_charge', confidence: 'anchored', recordedAt: now.toISOString() }],
                ['car-b', { socPct: 20, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-06T23:00:00Z' }],
            ]),
            rawSnapshotsByJob: new Map([['car-a', afterRun1Snap]]),
            confirmedAnchorByJob: new Map([
                ['car-a', { source: 'manual', recordedAt: '2026-12-06T23:00:00Z' }],
            ]),
            dismissedEndedAt: new Date(run1!.chargeEndedAt),
            now,
        });
        const carACand2 = run2?.candidates.find(c => c.vehicleJobId === 'car-a');
        expect(carACand2?.estimatedSocPct).toBe(5);
        expect(carACand2?.unclampedSocPct).toBeUndefined();
    });

    it('prompts for the home job-order first car and lists candidates by sortOrder, ignoring the stored selection', () => {
        // One 10 wall-kWh run, both cars eligible. The later car carries the old selection flags,
        // but the home's job order decides the primary car.
        const watts = [
            ...Array(6).fill(500),
            ...Array(12).fill(10500),
            ...Array(6).fill(500),
        ];
        const rows = makeSeries('2026-12-07T00:00:00Z', watts);
        const carFirst = makeCar({ id: 'car-a', name: 'Car A', sortOrder: 0, isSelected: false, isLastEv: false });
        const carSecond = makeCar({ id: 'car-b', name: 'Car B', sortOrder: 1, isSelected: true, isLastEv: true });
        const input = {
            rows,
            socByJob: new Map(),
            dismissedEndedAt: null,
            now: new Date('2026-12-07T18:00:00Z'),
        };

        const detected = detectCompletedEvCharge({ ...input, cars: [carFirst, carSecond] });
        expect(detected?.vehicleJobId).toBe('car-a');
        expect(detected?.candidates.map(c => c.vehicleJobId)).toEqual(['car-a', 'car-b']);

        const reversed = detectCompletedEvCharge({ ...input, cars: [carSecond, carFirst] });
        expect(reversed?.vehicleJobId).toBe('car-a');
        expect(reversed?.candidates.map(c => c.vehicleJobId)).toEqual(['car-a', 'car-b']);
    });
});
