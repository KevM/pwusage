// Efficiency unit conversion and presets for EV driving forecast settings.
// Stored canonically on SmartShiftCarSettingsDTO as `efficiencyMiPerKwh`.

export type EfficiencyUnit = 'mi_per_kwh' | 'wh_per_mi' | 'km_per_kwh' | 'kwh_per_100km';

export const KM_PER_MILE = 1.609344;
export const MINIMUM_EFFICIENCY_MI_PER_KWH = 0.5;
export const MAXIMUM_EFFICIENCY_MI_PER_KWH = 10;

export interface EfficiencyUnitOption {
    unit: EfficiencyUnit;
    label: string;
    shortLabel: string;
    step: number;
}

export const EFFICIENCY_UNITS: readonly EfficiencyUnitOption[] = [
    { unit: 'mi_per_kwh', label: 'mi/kWh', shortLabel: 'mi/kWh', step: 0.1 },
    { unit: 'wh_per_mi', label: 'Wh/mi', shortLabel: 'Wh/mi', step: 5 },
    { unit: 'km_per_kwh', label: 'km/kWh', shortLabel: 'km/kWh', step: 0.1 },
    { unit: 'kwh_per_100km', label: 'kWh/100km', shortLabel: 'kWh/100km', step: 0.5 },
];

export interface EfficiencyPreset {
    id: 'sedan' | 'crossover' | 'suv_truck';
    label: string;
    efficiencyMiPerKwh: number;
}

export const EFFICIENCY_PRESETS: readonly EfficiencyPreset[] = [
    { id: 'sedan', label: 'Sedan', efficiencyMiPerKwh: 3.8 },
    { id: 'crossover', label: 'Crossover', efficiencyMiPerKwh: 3.3 },
    { id: 'suv_truck', label: 'SUV / Truck', efficiencyMiPerKwh: 2.3 },
];

/** Converts canonical mi/kWh into the selected display unit. */
export function fromMiPerKwh(miPerKwh: number, unit: EfficiencyUnit): number {
    if (!Number.isFinite(miPerKwh) || miPerKwh <= 0) return 0;
    switch (unit) {
        case 'mi_per_kwh':
            return miPerKwh;
        case 'wh_per_mi':
            return 1000 / miPerKwh;
        case 'km_per_kwh':
            return miPerKwh * KM_PER_MILE;
        case 'kwh_per_100km':
            return 100 / (miPerKwh * KM_PER_MILE);
    }
}

/** Converts a display-unit value back to canonical mi/kWh; returns null if invalid. */
export function toMiPerKwh(value: number, unit: EfficiencyUnit): number | null {
    if (!Number.isFinite(value) || value <= 0) return null;
    let miPerKwh: number;
    switch (unit) {
        case 'mi_per_kwh':
            miPerKwh = value;
            break;
        case 'wh_per_mi':
            miPerKwh = 1000 / value;
            break;
        case 'km_per_kwh':
            miPerKwh = value / KM_PER_MILE;
            break;
        case 'kwh_per_100km':
            miPerKwh = 100 / (value * KM_PER_MILE);
            break;
    }
    if (!Number.isFinite(miPerKwh)) return null;
    return Math.round(miPerKwh * 100) / 100;
}

/** Formats a canonical mi/kWh value for display in the given unit. */
export function formatEfficiency(miPerKwh: number, unit: EfficiencyUnit): string {
    const converted = fromMiPerKwh(miPerKwh, unit);
    const decimals = unit === 'wh_per_mi' ? 0 : 1;
    const option = EFFICIENCY_UNITS.find(u => u.unit === unit)!;
    return `${converted.toFixed(decimals)} ${option.shortLabel}`;
}
