import { getBatteryActivity, type BatteryActivity } from './live-indicators';

export interface HeaderMetricsModel {
    solarFormatted: string;
    gridFormatted: string;
    loadFormatted: string;
    gridDirection: 'import' | 'export' | 'none';
    /** Null when the charge reading is too old to show as current. */
    batteryPercentage: number | null;
    batteryActivity: BatteryActivity;
}

/** One live power reading (`GET /api/site/[id]/power`'s `live` plus `stateOfCharge`). */
export interface HeaderPowerReading {
    solarPower: number;
    loadPower: number;
    batteryPower: number;
    gridPower: number;
    stateOfCharge: number | null;
}

export function buildHeaderMetricsModel(stats: HeaderPowerReading): HeaderMetricsModel {
    const threshold = 100; // 100 Watts threshold

    const solarFormatted = (Math.abs(stats.solarPower) / 1000).toFixed(1);
    const gridFormatted = (Math.abs(stats.gridPower) / 1000).toFixed(1);
    const loadFormatted = (Math.abs(stats.loadPower) / 1000).toFixed(1);

    let gridDirection: 'import' | 'export' | 'none' = 'none';
    if (stats.gridPower > threshold) {
        gridDirection = 'import';
    } else if (stats.gridPower < -threshold) {
        gridDirection = 'export';
    }

    const batteryActivity = getBatteryActivity(stats.batteryPower);

    return {
        solarFormatted,
        gridFormatted,
        loadFormatted,
        gridDirection,
        batteryPercentage: stats.stateOfCharge,
        batteryActivity,
    };
}
