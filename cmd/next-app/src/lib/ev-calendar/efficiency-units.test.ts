import { describe, expect, it } from 'vitest';
import {
    EFFICIENCY_PRESETS,
    formatEfficiency,
    fromMiPerKwh,
    toMiPerKwh,
} from './efficiency-units';

describe('efficiency-units', () => {
    it('round-trips canonical mi/kWh across all four units', () => {
        const canonical = 3.5;
        expect(toMiPerKwh(fromMiPerKwh(canonical, 'mi_per_kwh'), 'mi_per_kwh')).toBeCloseTo(canonical, 2);
        expect(toMiPerKwh(fromMiPerKwh(canonical, 'wh_per_mi'), 'wh_per_mi')).toBeCloseTo(canonical, 2);
        expect(toMiPerKwh(fromMiPerKwh(canonical, 'km_per_kwh'), 'km_per_kwh')).toBeCloseTo(canonical, 2);
        expect(toMiPerKwh(fromMiPerKwh(canonical, 'kwh_per_100km'), 'kwh_per_100km')).toBeCloseTo(canonical, 2);
    });

    it('formats presets cleanly', () => {
        const sedan = EFFICIENCY_PRESETS.find(p => p.id === 'sedan')!;
        expect(sedan.efficiencyMiPerKwh).toBe(3.8);
        expect(formatEfficiency(sedan.efficiencyMiPerKwh, 'mi_per_kwh')).toBe('3.8 mi/kWh');
        expect(formatEfficiency(sedan.efficiencyMiPerKwh, 'wh_per_mi')).toBe('263 Wh/mi');
        expect(formatEfficiency(sedan.efficiencyMiPerKwh, 'km_per_kwh')).toBe('6.1 km/kWh');
        expect(formatEfficiency(sedan.efficiencyMiPerKwh, 'kwh_per_100km')).toBe('16.4 kWh/100km');
    });

    it('rejects non-positive or non-finite inputs', () => {
        expect(toMiPerKwh(0, 'mi_per_kwh')).toBeNull();
        expect(toMiPerKwh(-3, 'wh_per_mi')).toBeNull();
        expect(toMiPerKwh(Number.NaN, 'km_per_kwh')).toBeNull();
    });
});
