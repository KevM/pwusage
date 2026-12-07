import { describe, expect, it } from 'vitest';
import {
    applyCarChargeQuickEdit,
    DEFAULT_CAR_DURATION_HOURS,
    DEFAULT_CAR_ENERGY_KWH,
    JOB_TEMPLATES,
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
