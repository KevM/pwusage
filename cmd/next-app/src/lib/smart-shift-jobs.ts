import type {
    SmartShiftCarSettingsDTO,
    SmartShiftLoadProfileDTO,
} from './smart-shift-wasm';

export type JobKind = 'car' | 'appliance' | 'custom';
export type JobSize = 'small' | 'medium' | 'large';
export type CarChargingLevel = 'level1' | 'level2';

export interface SiteLoadProfile extends SmartShiftLoadProfileDTO {
    sortOrder: number;
    isSelected: boolean;
    isLastEv: boolean;
    createdAt?: string;
    updatedAt?: string;
}

export interface CreateJobInput {
    name: string;
    kind: JobKind;
    energyKwh?: number;
    durationHours?: number;
    carSettings?: SmartShiftCarSettingsDTO | null;
    size?: JobSize | null;
    actionVerb?: string | null;
    symbol?: string | null;
}

export interface UpdateJobInput {
    name?: string;
    energyKwh?: number;
    durationHours?: number;
    carSettings?: SmartShiftCarSettingsDTO | null;
    size?: JobSize | null;
    actionVerb?: string | null;
    symbol?: string | null;
    /** Quick-edit 5% stepped charge update for EV jobs. */
    quickEditCarCharge?: {
        current?: number;
        target?: number;
    };
}

export const MAXIMUM_JOB_NAME_LENGTH = 120;
export const MAXIMUM_CAR_CAPACITY_KWH = 200;
export const CAR_CHARGE_STEP = 5;
export const DEFAULT_CAR_ENERGY_KWH = 36;
export const DEFAULT_CAR_DURATION_HOURS = 4;

export interface JobSizePreset {
    size: JobSize;
    title: string;
    defaultEnergyKwh: number;
    energyStepKwh: number;
    defaultDurationHours: number;
}

export const JOB_SIZE_PRESETS: readonly JobSizePreset[] = [
    { size: 'small', title: 'Small', defaultEnergyKwh: 1.5, energyStepKwh: 0.5, defaultDurationHours: 1 },
    { size: 'medium', title: 'Medium', defaultEnergyKwh: 6, energyStepKwh: 1, defaultDurationHours: 2 },
    { size: 'large', title: 'Large', defaultEnergyKwh: 20, energyStepKwh: 5, defaultDurationHours: 4 },
];

export interface JobTemplate {
    id: string;
    title: string;
    subtitle: string;
    symbol: string;
    draft: {
        name: string;
        kind: JobKind;
        energyKwh: number;
        durationHours: number;
        carSettings: SmartShiftCarSettingsDTO | null;
        size: JobSize | null;
        symbol: string | null;
    };
}

export const JOB_TEMPLATES: readonly JobTemplate[] = [
    {
        id: 'ev',
        title: 'Electric car',
        subtitle: 'Battery size, charge now and target',
        symbol: 'car.fill',
        draft: {
            name: 'Charge the car',
            kind: 'car',
            energyKwh: DEFAULT_CAR_ENERGY_KWH,
            durationHours: DEFAULT_CAR_DURATION_HOURS,
            carSettings: {
                capacityKwh: 60,
                initialStateOfCharge: 20,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
            },
            size: null,
            symbol: 'car.fill',
        },
    },
    {
        id: 'dishwasher',
        title: 'Wash the dishes',
        subtitle: '5 kWh · 2 hr',
        symbol: 'dishwasher.fill',
        draft: {
            name: 'Wash the dishes',
            kind: 'appliance',
            energyKwh: 5,
            durationHours: 2,
            carSettings: null,
            size: null,
            symbol: 'dishwasher.fill',
        },
    },
    {
        id: 'washer',
        title: 'Wash the laundry',
        subtitle: '2 kWh · 1.5 hr',
        symbol: 'washer.fill',
        draft: {
            name: 'Wash the laundry',
            kind: 'appliance',
            energyKwh: 2,
            durationHours: 1.5,
            carSettings: null,
            size: null,
            symbol: 'washer.fill',
        },
    },
    {
        id: 'dryer',
        title: 'Dry the laundry',
        subtitle: '3 kWh · 1 hr',
        symbol: 'dryer.fill',
        draft: {
            name: 'Dry the laundry',
            kind: 'appliance',
            energyKwh: 3,
            durationHours: 1,
            carSettings: null,
            size: null,
            symbol: 'dryer.fill',
        },
    },
    {
        id: 'washer-dryer-combo',
        title: 'Wash and dry the laundry',
        subtitle: '8 kWh · 3 hr',
        symbol: 'washer.fill',
        draft: {
            name: 'Wash and dry the laundry',
            kind: 'appliance',
            energyKwh: 8,
            durationHours: 3,
            carSettings: null,
            size: null,
            symbol: 'washer.fill',
        },
    },
    {
        id: 'custom',
        title: 'Custom job',
        subtitle: 'Pick Small, Medium or Large',
        symbol: 'slider.horizontal.3',
        draft: {
            name: '',
            kind: 'custom',
            energyKwh: 6,
            durationHours: 2,
            carSettings: null,
            size: 'medium',
            symbol: 'slider.horizontal.3',
        },
    },
];

export interface StarterProfileSeed {
    id: string;
    name: string;
    kind: JobKind;
    energyKwh: number;
    durationHours: number;
    carSettings: SmartShiftCarSettingsDTO | null;
    size: JobSize | null;
    actionVerb: string | null;
    symbol: string | null;
    sortOrder: number;
    isSelected: boolean;
    isLastEv: boolean;
}

export const STARTER_LOAD_PROFILES: readonly StarterProfileSeed[] = [
    {
        id: 'car',
        name: 'Charge the car',
        kind: 'car',
        energyKwh: DEFAULT_CAR_ENERGY_KWH,
        durationHours: DEFAULT_CAR_DURATION_HOURS,
        carSettings: {
            capacityKwh: 60,
            initialStateOfCharge: 20,
            targetStateOfCharge: 80,
            chargingLevel: 'level2',
        },
        size: null,
        actionVerb: null,
        symbol: null,
        sortOrder: 0,
        isSelected: true,
        isLastEv: true,
    },
    {
        id: 'dishwasher',
        name: 'Wash the dishes',
        kind: 'appliance',
        energyKwh: 5,
        durationHours: 2,
        carSettings: null,
        size: null,
        actionVerb: null,
        symbol: null,
        sortOrder: 1,
        isSelected: false,
        isLastEv: false,
    },
    {
        id: 'washer',
        name: 'Wash the laundry',
        kind: 'appliance',
        energyKwh: 2,
        durationHours: 1.5,
        carSettings: null,
        size: null,
        actionVerb: null,
        symbol: null,
        sortOrder: 2,
        isSelected: false,
        isLastEv: false,
    },
    {
        id: 'dryer',
        name: 'Dry the laundry',
        kind: 'appliance',
        energyKwh: 3,
        durationHours: 1,
        carSettings: null,
        size: null,
        actionVerb: null,
        symbol: null,
        sortOrder: 3,
        isSelected: false,
        isLastEv: false,
    },
    {
        id: 'washer-dryer-combo',
        name: 'Wash and dry the laundry',
        kind: 'appliance',
        energyKwh: 8,
        durationHours: 3,
        carSettings: null,
        size: null,
        actionVerb: null,
        symbol: null,
        sortOrder: 4,
        isSelected: false,
        isLastEv: false,
    },
    {
        id: 'custom-example',
        name: 'Bake bread',
        kind: 'custom',
        energyKwh: 20,
        durationHours: 4,
        carSettings: null,
        size: null,
        actionVerb: null,
        symbol: null,
        sortOrder: 5,
        isSelected: false,
        isLastEv: false,
    },
];

export function snapCarCharge(value: number): number {
    if (!Number.isFinite(value)) return 0;
    const nearest = Math.floor(value / CAR_CHARGE_STEP + 0.5) * CAR_CHARGE_STEP;
    return Math.min(100, Math.max(0, nearest));
}

export function stepUpCarCharge(value: number): number {
    return Math.min(100, snapCarCharge(value) + CAR_CHARGE_STEP);
}

export function stepDownCarCharge(value: number): number {
    return Math.max(0, snapCarCharge(value) - CAR_CHARGE_STEP);
}

export function applyCarChargeQuickEdit(
    settings: SmartShiftCarSettingsDTO,
    patch: { current?: number; target?: number },
): SmartShiftCarSettingsDTO {
    let initialStateOfCharge = settings.initialStateOfCharge;
    let targetStateOfCharge = settings.targetStateOfCharge;
    if (patch.current !== undefined) {
        initialStateOfCharge = snapCarCharge(patch.current);
        targetStateOfCharge = Math.max(targetStateOfCharge, initialStateOfCharge);
    }
    if (patch.target !== undefined) {
        targetStateOfCharge = Math.max(snapCarCharge(patch.target), initialStateOfCharge);
    }
    return {
        ...settings,
        initialStateOfCharge,
        targetStateOfCharge,
    };
}

export function normalizeOptionalText(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function isValidJobKind(value: unknown): value is JobKind {
    return value === 'car' || value === 'appliance' || value === 'custom';
}

export function isValidJobSize(value: unknown): value is JobSize {
    return value === 'small' || value === 'medium' || value === 'large';
}

export function isValidCarChargingLevel(value: unknown): value is CarChargingLevel {
    return value === 'level1' || value === 'level2';
}

export interface ValidatedJobFields {
    name: string;
    kind: JobKind;
    energyKwh: number;
    durationHours: number;
    carSettings: SmartShiftCarSettingsDTO | null;
    size: JobSize | null;
    actionVerb: string | null;
    symbol: string | null;
}

export function validateJobFields(candidate: {
    name: unknown;
    kind: unknown;
    energyKwh: unknown;
    durationHours: unknown;
    carSettings: unknown;
    size: unknown;
    actionVerb?: unknown;
    symbol?: unknown;
}): { ok: true; value: ValidatedJobFields } | { ok: false; error: string } {
    if (typeof candidate.name !== 'string') {
        return { ok: false, error: 'Enter a job name.' };
    }
    const name = candidate.name.trim();
    if (name.length === 0 || name.length > MAXIMUM_JOB_NAME_LENGTH) {
        return { ok: false, error: `Job name must be 1 to ${MAXIMUM_JOB_NAME_LENGTH} characters.` };
    }

    if (!isValidJobKind(candidate.kind)) {
        return { ok: false, error: 'Invalid job kind.' };
    }
    const kind = candidate.kind;

    if (typeof candidate.energyKwh !== 'number' || !Number.isFinite(candidate.energyKwh) || candidate.energyKwh <= 0) {
        return { ok: false, error: 'Energy must be greater than zero.' };
    }
    if (
        typeof candidate.durationHours !== 'number' ||
        !Number.isFinite(candidate.durationHours) ||
        candidate.durationHours <= 0
    ) {
        return { ok: false, error: 'Duration must be greater than zero.' };
    }

    let size: JobSize | null = null;
    if (candidate.size !== undefined && candidate.size !== null) {
        if (!isValidJobSize(candidate.size)) {
            return { ok: false, error: 'Invalid job size.' };
        }
        if (kind !== 'custom') {
            return { ok: false, error: 'Job size is only allowed on custom jobs.' };
        }
        size = candidate.size;
    }

    let carSettings: SmartShiftCarSettingsDTO | null = null;
    if (kind === 'car') {
        if (!candidate.carSettings || typeof candidate.carSettings !== 'object') {
            return { ok: false, error: 'Car charge settings are required for electric car jobs.' };
        }
        const raw = candidate.carSettings as Record<string, unknown>;
        const capacityKwh = raw.capacityKwh;
        const initialStateOfCharge = raw.initialStateOfCharge;
        const targetStateOfCharge = raw.targetStateOfCharge;
        const chargingLevel = raw.chargingLevel;

        if (
            typeof capacityKwh !== 'number' ||
            !Number.isFinite(capacityKwh) ||
            capacityKwh <= 0 ||
            capacityKwh > MAXIMUM_CAR_CAPACITY_KWH
        ) {
            return { ok: false, error: `Battery capacity must be between 1 and ${MAXIMUM_CAR_CAPACITY_KWH} kWh.` };
        }
        if (
            typeof initialStateOfCharge !== 'number' ||
            !Number.isFinite(initialStateOfCharge) ||
            initialStateOfCharge < 0 ||
            initialStateOfCharge > 100
        ) {
            return { ok: false, error: 'Current charge must be between 0% and 100%.' };
        }
        if (
            typeof targetStateOfCharge !== 'number' ||
            !Number.isFinite(targetStateOfCharge) ||
            targetStateOfCharge < initialStateOfCharge ||
            targetStateOfCharge > 100
        ) {
            return { ok: false, error: 'Target charge must be at least current charge and at most 100%.' };
        }
        if (!isValidCarChargingLevel(chargingLevel)) {
            return { ok: false, error: 'Charging level must be Level 1 or Level 2.' };
        }
        carSettings = {
            capacityKwh,
            initialStateOfCharge,
            targetStateOfCharge,
            chargingLevel,
        };
    } else if (candidate.carSettings !== undefined && candidate.carSettings !== null) {
        return { ok: false, error: 'Car charge settings are only allowed on electric car jobs.' };
    }

    const actionVerb = normalizeOptionalText(candidate.actionVerb as string | null | undefined);
    const symbol = normalizeOptionalText(candidate.symbol as string | null | undefined);

    return {
        ok: true,
        value: {
            name,
            kind,
            energyKwh: candidate.energyKwh,
            durationHours: candidate.durationHours,
            carSettings,
            size,
            actionVerb,
            symbol,
        },
    };
}
