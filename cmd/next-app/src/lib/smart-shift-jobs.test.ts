import { describe, expect, it } from 'vitest';
import {
    applyCarChargeQuickEdit,
    DEFAULT_CAR_DURATION_HOURS,
    DEFAULT_CAR_ENERGY_KWH,
    drivingWallKwh,
    JOB_TEMPLATES,
    mergeCarDrivingSettings,
    resolveCarDrivingSettings,
    snapCarCharge,
    stepDownCarCharge,
    stepUpCarCharge,
    validateJobFields,
} from './smart-shift-jobs';
import { deriveCarEnergyAndDuration } from './smart-shift-jobs-repo';

describe('smart-shift-jobs validation & car charge steps', () => {
    it('snaps car charge values to 5% increments and enforces target >= current', () => {
        expect(snapCarCharge(22)).toBe(20);
        expect(snapCarCharge(23)).toBe(25);
        expect(snapCarCharge(-5)).toBe(0);
        expect(snapCarCharge(104)).toBe(100);
        expect(stepUpCarCharge(22)).toBe(25);
        expect(stepDownCarCharge(22)).toBe(15);

        const raisedCurrent = applyCarChargeQuickEdit(
            { capacityKwh: 60, initialStateOfCharge: 20, targetStateOfCharge: 50, chargingLevel: 'level2' },
            { current: 63 },
        );
        expect(raisedCurrent.initialStateOfCharge).toBe(65);
        expect(raisedCurrent.targetStateOfCharge).toBe(65);

        const loweredTarget = applyCarChargeQuickEdit(
            { capacityKwh: 60, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2' },
            { target: 25 },
        );
        expect(loweredTarget.targetStateOfCharge).toBe(40);
    });

    it('rejects invalid capacities, target < initial, and size on non-custom jobs', () => {
        expect(
            validateJobFields({
                name: 'Model 3',
                kind: 'car',
                energyKwh: 36,
                durationHours: 4,
                carSettings: {
                    capacityKwh: 201,
                    initialStateOfCharge: 20,
                    targetStateOfCharge: 80,
                    chargingLevel: 'level2',
                },
                size: null,
            }).ok,
        ).toBe(false);

        expect(
            validateJobFields({
                name: 'Model 3',
                kind: 'car',
                energyKwh: 36,
                durationHours: 4,
                carSettings: {
                    capacityKwh: 60,
                    initialStateOfCharge: 60,
                    targetStateOfCharge: 40,
                    chargingLevel: 'level2',
                },
                size: null,
            }).ok,
        ).toBe(false);

        expect(
            validateJobFields({
                name: 'Dishwasher',
                kind: 'appliance',
                energyKwh: 5,
                durationHours: 2,
                carSettings: null,
                size: 'small',
            }).ok,
        ).toBe(false);
    });

    it('derives EV wall kWh and duration via Wasm with positive fallback when target === initial', async () => {
        const normal = await deriveCarEnergyAndDuration({
            capacityKwh: 60,
            initialStateOfCharge: 20,
            targetStateOfCharge: 80,
            chargingLevel: 'level2',
        });
        expect(normal.energyKwh).toBeGreaterThan(36);
        expect(normal.durationHours).toBeGreaterThan(0);

        const full = await deriveCarEnergyAndDuration({
            capacityKwh: 60,
            initialStateOfCharge: 80,
            targetStateOfCharge: 80,
            chargingLevel: 'level2',
        });
        expect(full.energyKwh).toBe(DEFAULT_CAR_ENERGY_KWH);
        expect(full.durationHours).toBe(DEFAULT_CAR_DURATION_HOURS);
    });

    it('uses the same SF Symbol glyph names as the iOS templates', () => {
        expect(JOB_TEMPLATES.map(t => [t.id, t.symbol, t.draft.symbol])).toEqual([
            ['ev', 'car.fill', 'car.fill'],
            ['dishwasher', 'dishwasher.fill', 'dishwasher.fill'],
            ['washer', 'washer.fill', 'washer.fill'],
            ['dryer', 'dryer.fill', 'dryer.fill'],
            ['washer-dryer-combo', 'washer.fill', 'washer.fill'],
            ['custom', 'slider.horizontal.3', 'slider.horizontal.3'],
        ]);
    });
});

describe('EV job driving settings (calendar forecast)', () => {
    const baseCar = { capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2' as const };
    const candidate = (carSettings: unknown) => ({
        name: 'Ioniq 5', kind: 'car', energyKwh: 30, durationHours: 4, carSettings, size: null,
    });

    it('keeps an existing saved EV job byte-for-byte when it has no driving fields', () => {
        const result = validateJobFields(candidate(baseCar));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.carSettings).toEqual(baseCar);
        expect(Object.keys(result.value.carSettings!)).toEqual(Object.keys(baseCar));
    });

    it('accepts and normalizes every driving field', () => {
        const result = validateJobFields(candidate({
            ...baseCar,
            efficiencyMiPerKwh: 3.4,
            chargingEfficiency: 0.88,
            calendarTags: ['#Ioniq5', ' ionic5 ', 'IONIQ5', 'my_car-2'],
            isDefaultCalendarCar: true,
            comfortFloorPct: 25,
            dailyBaselineMiles: 8,
        }));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.carSettings).toEqual({
            ...baseCar,
            efficiencyMiPerKwh: 3.4,
            chargingEfficiency: 0.88,
            calendarTags: ['ioniq5', 'ionic5', 'my_car-2'],
            isDefaultCalendarCar: true,
            comfortFloorPct: 25,
            dailyBaselineMiles: 8,
        });
    });

    it('accepts the efficiency bounds the error message names', () => {
        for (const efficiencyMiPerKwh of [0.5, 10]) {
            const result = validateJobFields(candidate({ ...baseCar, efficiencyMiPerKwh }));
            expect(result.ok).toBe(true);
        }
    });

    it('treats null efficiency as unset', () => {
        const result = validateJobFields(candidate({ ...baseCar, efficiencyMiPerKwh: null }));
        expect(result.ok && result.value.carSettings).toEqual({ ...baseCar, efficiencyMiPerKwh: null });
    });

    it.each([
        [{ efficiencyMiPerKwh: 0 }, 'Efficiency'],
        [{ efficiencyMiPerKwh: 12 }, 'Efficiency'],
        [{ chargingEfficiency: 0.4 }, 'Charging efficiency'],
        [{ chargingEfficiency: 1.2 }, 'Charging efficiency'],
        [{ calendarTags: 'ioniq5' }, 'Calendar tags'],
        [{ calendarTags: ['has space'] }, 'Calendar tags'],
        [{ calendarTags: [''] }, 'Calendar tags'],
        [{ calendarTags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, 'Calendar tags'],
        [{ isDefaultCalendarCar: 'yes' }, 'default car'],
        [{ comfortFloorPct: 22 }, 'Comfort floor'],
        [{ comfortFloorPct: 95 }, 'Comfort floor'],
        [{ dailyBaselineMiles: -1 }, 'Daily miles'],
        [{ dailyBaselineMiles: 501 }, 'Daily miles'],
    ])('rejects invalid driving field %j', (patch, message) => {
        const result = validateJobFields(candidate({ ...baseCar, ...patch }));
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error).toContain(message);
    });

    it('resolves defaults for unset driving fields', () => {
        expect(resolveCarDrivingSettings(baseCar)).toEqual({
            efficiencyMiPerKwh: null,
            chargingEfficiency: 0.9,
            calendarTags: [],
            isDefaultCalendarCar: false,
            comfortFloorPct: 20,
            dailyBaselineMiles: 0,
        });
        expect(resolveCarDrivingSettings({ ...baseCar, efficiencyMiPerKwh: 3, calendarTags: ['a'] })).toMatchObject({
            efficiencyMiPerKwh: 3,
            calendarTags: ['a'],
        });
    });

    it('keeps saved driving fields when a client re-sends only the charge fields', () => {
        const saved = { ...baseCar, efficiencyMiPerKwh: 3.4, calendarTags: ['ioniq5'], comfortFloorPct: 30 };
        const fromOldClient = { ...baseCar, initialStateOfCharge: 50 };
        expect(mergeCarDrivingSettings(saved, fromOldClient)).toEqual({
            ...fromOldClient,
            efficiencyMiPerKwh: 3.4,
            calendarTags: ['ioniq5'],
            comfortFloorPct: 30,
        });
        // An explicit null clears a field; an explicit value replaces it.
        expect(mergeCarDrivingSettings(saved, { ...baseCar, efficiencyMiPerKwh: null, calendarTags: [] })).toEqual({
            ...baseCar,
            efficiencyMiPerKwh: null,
            calendarTags: [],
            comfortFloorPct: 30,
        });
        expect(mergeCarDrivingSettings(null, baseCar)).toEqual(baseCar);
    });

    it('wall kWh for a drive includes the charging loss', () => {
        expect(drivingWallKwh(34, { efficiencyMiPerKwh: 3.4, chargingEfficiency: 0.9 })).toBeCloseTo(11.111, 3);
        expect(drivingWallKwh(34, { efficiencyMiPerKwh: null, chargingEfficiency: 0.9 })).toBeNull();
    });
});
