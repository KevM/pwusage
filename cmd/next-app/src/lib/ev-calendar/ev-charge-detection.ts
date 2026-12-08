import { energyToAveragePower } from '../energy-utils';
import { resolveCarDrivingSettings, snapCarCharge, type SiteLoadProfile } from '../smart-shift-jobs';
import type { VehicleCurrentSoc, VehicleSocSnapshot } from './vehicle-soc-repo';

// Detects completed EV-scale home loads from 5-minute EnergyData so v1 can surface a 1-tap
// confirmation ("Detected a ~34 kWh charge — update Ioniq 5 to 80%?") rather than silently
// overwriting SoC.

const EV_LEVEL2_DELTA_W = 2400;
const EV_LEVEL1_DELTA_W = 1100;
const RETURN_TO_BASELINE_MARGIN_W = 750;
const MIN_SAMPLES_FOR_DETECTION = 12;
const MIN_DURATION_MS = 30 * 60 * 1000;
const MIN_ADDED_WALL_KWH = 4.0;
const MIN_QUIET_TAIL_SAMPLES = 2;
const MAX_GAP_SLOT_MS = 10 * 60 * 1000;
const QUIET_PERCENTILE = 0.2;

export interface DetectedEvChargeCandidate {
    vehicleJobId: string;
    vehicleName: string;
    estimatedSocPct: number;
}

export interface DetectedEvChargePrompt {
    vehicleJobId: string;
    vehicleName: string;
    addedWallKwh: number;
    estimatedSocPct: number;
    chargeEndedAt: string;
    candidates: DetectedEvChargeCandidate[];
}

interface PowerSlot {
    ms: number;
    watts: number;
    kwhTotal: number;
    durationHours: number;
}

function toMs(ts: Date | string): number {
    return ts instanceof Date ? ts.getTime() : Date.parse(ts);
}

const roundOne = (value: number) => Math.round(value * 10) / 10;

/**
 * Scans 5-minute `EnergyData` for the most recent completed EV-scale home load.
 * Returns null if no eligible completed charge exists after `latestAnchor` / `dismissedEndedAt`.
 */
export function detectCompletedEvCharge(params: {
    rows: readonly { timestamp: Date | string; load_power: number }[];
    cars: readonly SiteLoadProfile[];
    socByJob: ReadonlyMap<string, VehicleCurrentSoc>;
    /** Confirmed anchors (`source !== 'estimated_drift'`) per car job; falls back to `socByJob`. */
    confirmedAnchorByJob?: ReadonlyMap<string, { recordedAt: string }>;
    /** Latest persisted snapshots (unclamped baseline trajectory source). */
    rawSnapshotsByJob?: ReadonlyMap<string, VehicleSocSnapshot>;
    dismissedEndedAt: Date | null;
    now: Date;
}): DetectedEvChargePrompt | null {
    const carJobs = params.cars.filter(c => c.kind === 'car' && c.carSettings);
    if (carJobs.length === 0) return null;

    const slots: PowerSlot[] = [];
    for (const row of params.rows) {
        const ms = toMs(row.timestamp);
        if (!Number.isFinite(ms) || ms > params.now.getTime()) continue;
        if (!Number.isFinite(row.load_power) || row.load_power < 0) continue;
        slots.push({
            ms,
            watts: energyToAveragePower(row.load_power),
            kwhTotal: row.load_power / 1000,
            durationHours: 5 / 60,
        });
    }
    slots.sort((a, b) => a.ms - b.ms);
    if (slots.length < MIN_SAMPLES_FOR_DETECTION) return null;

    const sortedWatts = slots.map(s => s.watts).sort((a, b) => a - b);
    const baselineW = sortedWatts[Math.floor(sortedWatts.length * QUIET_PERCENTILE)];
    // If any car uses Level 1, keep the Level 1 threshold so a Level 2 car doesn't hide its charges.
    const hasLevel1 = carJobs.some(c => c.carSettings?.chargingLevel === 'level1');
    const minDeltaW = hasLevel1 ? EV_LEVEL1_DELTA_W : EV_LEVEL2_DELTA_W;
    const activeThresholdW = baselineW + minDeltaW;
    const quietThresholdW = baselineW + RETURN_TO_BASELINE_MARGIN_W;

    // Require the newest samples to be quiet so an active charge is not treated as finished.
    const tail = slots.slice(-MIN_QUIET_TAIL_SAMPLES);
    if (tail.some(s => s.watts > quietThresholdW)) return null;

    const runs: Array<{ startMs: number; endMs: number; addedWallKwh: number }> = [];
    let currentRun: { startMs: number; lastMs: number; addedWallKwh: number } | null = null;

    for (let i = 0; i < slots.length; i += 1) {
        const slot = slots[i];
        const prev = i > 0 ? slots[i - 1] : null;
        const contiguous = prev !== null && slot.ms - prev.ms <= MAX_GAP_SLOT_MS;

        if (!currentRun) {
            if (slot.watts >= activeThresholdW) {
                const excessKw = Math.max(0, (slot.watts - baselineW) / 1000);
                currentRun = {
                    startMs: slot.ms,
                    lastMs: slot.ms,
                    addedWallKwh: excessKw * slot.durationHours,
                };
            }
            continue;
        }

        if (contiguous && slot.watts > quietThresholdW) {
            const excessKw = Math.max(0, (slot.watts - baselineW) / 1000);
            currentRun.lastMs = slot.ms;
            currentRun.addedWallKwh += excessKw * slot.durationHours;
            continue;
        }

        // Allow a single-slot transient dip inside an otherwise continuous run.
        const next = i + 1 < slots.length ? slots[i + 1] : null;
        if (contiguous && next && next.ms - slot.ms <= MAX_GAP_SLOT_MS && next.watts >= activeThresholdW) {
            currentRun.lastMs = slot.ms;
            continue;
        }

        const endMs = currentRun.lastMs + 5 * 60 * 1000;
        if (endMs - currentRun.startMs >= MIN_DURATION_MS && currentRun.addedWallKwh >= MIN_ADDED_WALL_KWH) {
            runs.push({ startMs: currentRun.startMs, endMs, addedWallKwh: currentRun.addedWallKwh });
        }
        currentRun = null;
    }

    const unconsumedRuns = params.dismissedEndedAt
        ? runs.filter(r => r.endMs > params.dismissedEndedAt!.getTime())
        : runs;
    if (unconsumedRuns.length === 0) return null;
    const latestRun = unconsumedRuns[unconsumedRuns.length - 1];

    // Only confirmed anchors (manual, detected_charge, or measured telemetry) suppress a charge;
    // `estimated_drift` snapshots only deducted driving and never accounted for charging.
    const runsByCar = new Map<string, typeof unconsumedRuns>();
    const eligibleCars = carJobs.filter(car => {
        const confirmed = params.confirmedAnchorByJob?.get(car.id);
        let anchorMs = Number.NaN;
        if (confirmed) {
            anchorMs = Date.parse(confirmed.recordedAt);
        } else {
            const current = params.socByJob.get(car.id);
            if (current && current.source !== 'estimated_drift') {
                anchorMs = Date.parse(current.recordedAt);
            }
        }
        const carRuns = Number.isFinite(anchorMs)
            ? unconsumedRuns.filter(r => r.endMs > anchorMs)
            : unconsumedRuns;
        if (carRuns.length === 0) return false;
        runsByCar.set(car.id, carRuns);
        return true;
    });
    if (eligibleCars.length === 0) return null;

    const primaryCar =
        eligibleCars.find(c => c.isSelected)
        ?? eligibleCars.find(c => c.isLastEv)
        ?? eligibleCars[0];

    const candidates: DetectedEvChargeCandidate[] = eligibleCars.map(car => {
        const settings = car.carSettings!;
        const driving = resolveCarDrivingSettings(settings);
        const rawSnapshot = params.rawSnapshotsByJob?.get(car.id) ?? null;
        let unclampedCurrentSoc = params.socByJob.get(car.id)?.socPct ?? settings.initialStateOfCharge;
        if (
            rawSnapshot
            && driving.dailyBaselineMiles > 0
            && driving.efficiencyMiPerKwh !== null
            && driving.efficiencyMiPerKwh > 0
            && settings.capacityKwh > 0
        ) {
            const recordedMs = Date.parse(rawSnapshot.recordedAt);
            const elapsedDays = Number.isFinite(recordedMs) && params.now.getTime() > recordedMs
                ? (params.now.getTime() - recordedMs) / (24 * 60 * 60 * 1000)
                : 0;
            if (elapsedDays > 0) {
                const baselineDropPct = (((driving.dailyBaselineMiles * elapsedDays) / driving.efficiencyMiPerKwh) / settings.capacityKwh) * 100;
                unclampedCurrentSoc = rawSnapshot.socPct - baselineDropPct;
            }
        }
        const totalAddedWallKwh = (runsByCar.get(car.id) ?? [latestRun]).reduce((sum, r) => sum + r.addedWallKwh, 0);
        const addedBatteryKwh = totalAddedWallKwh * driving.chargingEfficiency;
        const deltaPct = settings.capacityKwh > 0 ? (addedBatteryKwh / settings.capacityKwh) * 100 : 0;
        return {
            vehicleJobId: car.id,
            vehicleName: car.name,
            estimatedSocPct: snapCarCharge(Math.max(0, Math.min(100, unclampedCurrentSoc + deltaPct))),
        };
    });

    const primaryCandidate = candidates.find(c => c.vehicleJobId === primaryCar.id) ?? candidates[0];
    const primaryAddedWallKwh = (runsByCar.get(primaryCandidate.vehicleJobId) ?? [latestRun])
        .reduce((sum, r) => sum + r.addedWallKwh, 0);
    return {
        vehicleJobId: primaryCandidate.vehicleJobId,
        vehicleName: primaryCandidate.vehicleName,
        addedWallKwh: roundOne(primaryAddedWallKwh),
        estimatedSocPct: primaryCandidate.estimatedSocPct,
        chargeEndedAt: new Date(latestRun.endMs).toISOString(),
        candidates,
    };
}
