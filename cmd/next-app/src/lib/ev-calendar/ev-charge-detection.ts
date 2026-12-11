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
    /** Pre-clamp SoC when still < 0 after confirming a partial set of runs so later runs reconcile accurately. */
    unclampedSocPct?: number;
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
    confirmedAnchorByJob?: ReadonlyMap<string, { recordedAt: string; source?: string }>;
    /** Latest persisted snapshots (unclamped baseline trajectory source). */
    rawSnapshotsByJob?: ReadonlyMap<string, VehicleSocSnapshot>;
    dismissedEndedAt: Date | null;
    now: Date;
}): DetectedEvChargePrompt | null {
    // The home's job order decides the primary car and the candidate order.
    const carJobs = params.cars
        .filter(c => c.kind === 'car' && c.carSettings)
        .sort((a, b) => a.sortOrder - b.sortOrder);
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

    type RunSlot = { startMs: number; endMs: number; addedWallKwh: number };
    const runs: Array<{ startMs: number; endMs: number; addedWallKwh: number; slots: RunSlot[] }> = [];
    let currentRun: { startMs: number; lastMs: number; addedWallKwh: number; slots: RunSlot[] } | null = null;

    for (let i = 0; i < slots.length; i += 1) {
        const slot = slots[i];
        const prev = i > 0 ? slots[i - 1] : null;
        const contiguous = prev !== null && slot.ms - prev.ms <= MAX_GAP_SLOT_MS;
        const slotEndMs = slot.ms + Math.round(slot.durationHours * 3_600_000);

        if (!currentRun) {
            if (slot.watts >= activeThresholdW) {
                const excessKw = Math.max(0, (slot.watts - baselineW) / 1000);
                const slotKwh = excessKw * slot.durationHours;
                currentRun = {
                    startMs: slot.ms,
                    lastMs: slot.ms,
                    addedWallKwh: slotKwh,
                    slots: [{ startMs: slot.ms, endMs: slotEndMs, addedWallKwh: slotKwh }],
                };
            }
            continue;
        }

        if (contiguous && slot.watts > quietThresholdW) {
            const excessKw = Math.max(0, (slot.watts - baselineW) / 1000);
            const slotKwh = excessKw * slot.durationHours;
            currentRun.lastMs = slot.ms;
            currentRun.addedWallKwh += slotKwh;
            currentRun.slots.push({ startMs: slot.ms, endMs: slotEndMs, addedWallKwh: slotKwh });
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
            runs.push({
                startMs: currentRun.startMs,
                endMs,
                addedWallKwh: currentRun.addedWallKwh,
                slots: currentRun.slots,
            });
        }
        currentRun = null;
    }

    const unconsumedRuns = params.dismissedEndedAt
        ? runs.filter(r => r.endMs > params.dismissedEndedAt!.getTime())
        : runs;
    if (unconsumedRuns.length === 0) return null;

    const runEnergyAfter = (run: (typeof unconsumedRuns)[number], cutoffMs: number): number => {
        if (!Number.isFinite(cutoffMs) || run.startMs >= cutoffMs) return run.addedWallKwh;
        if (run.endMs <= cutoffMs) return 0;
        let total = 0;
        for (const s of run.slots) {
            if (s.endMs <= cutoffMs) continue;
            if (s.startMs >= cutoffMs) {
                total += s.addedWallKwh;
            } else if (s.endMs > s.startMs) {
                total += s.addedWallKwh * ((s.endMs - cutoffMs) / (s.endMs - s.startMs));
            }
        }
        return total;
    };

    // Only confirmed anchors (manual or measured telemetry) suppress runs up through `recordedAt`;
    // `estimated_drift` never accounts for charging, and `detected_charge` confirmations advance
    // `dismissedEndedAt` per run so confirming an earlier run leaves later runs assignable to the same car.
    const suppressesByAnchor = (source: string) =>
        source !== 'estimated_drift' && (source !== 'detected_charge' || params.dismissedEndedAt === null);
    const anchorMsByCar = new Map<string, number>();
    const eligibleCars = carJobs.filter(car => {
        const confirmed = params.confirmedAnchorByJob?.get(car.id);
        let anchorMs = Number.NaN;
        if (confirmed) {
            if (suppressesByAnchor(confirmed.source ?? 'manual')) {
                anchorMs = Date.parse(confirmed.recordedAt);
            }
        } else {
            const current = params.socByJob.get(car.id);
            if (current && suppressesByAnchor(current.source)) {
                anchorMs = Date.parse(current.recordedAt);
            }
        }
        const totalPostAnchorKwh = unconsumedRuns.reduce((sum, run) => sum + runEnergyAfter(run, anchorMs), 0);
        if (totalPostAnchorKwh < MIN_ADDED_WALL_KWH) return false;
        anchorMsByCar.set(car.id, anchorMs);
        return true;
    });
    if (eligibleCars.length === 0) return null;

    // On a single-car site, every unconfirmed run belongs to that car, so sum them in one prompt.
    // On a multi-car site (even if only one car remains eligible after a manual update to another),
    // attribute one run at a time (earliest unanchored run first) so confirming one car never
    // bundles another car's session into it.
    const nextMultiCarRun = unconsumedRuns.find(run =>
        eligibleCars.some(car => runEnergyAfter(run, anchorMsByCar.get(car.id) ?? Number.NaN) >= MIN_ADDED_WALL_KWH),
    );
    const runsForPrompt = carJobs.length === 1
        ? unconsumedRuns
        : (nextMultiCarRun ? [nextMultiCarRun] : []);
    if (runsForPrompt.length === 0) return null;
    const promptEndedAtMs = runsForPrompt[runsForPrompt.length - 1].endMs;
    const addedWallByCar = new Map<string, number>();
    const promptCars = eligibleCars.filter(car => {
        const anchorMs = anchorMsByCar.get(car.id) ?? Number.NaN;
        const addedKwh = runsForPrompt.reduce((sum, run) => sum + runEnergyAfter(run, anchorMs), 0);
        if (addedKwh < MIN_ADDED_WALL_KWH) return false;
        addedWallByCar.set(car.id, addedKwh);
        return true;
    });
    if (promptCars.length === 0) return null;

    const primaryCar = promptCars[0];

    const candidates: DetectedEvChargeCandidate[] = promptCars.map(car => {
        const settings = car.carSettings!;
        const driving = resolveCarDrivingSettings(settings);
        const rawSnapshot = params.rawSnapshotsByJob?.get(car.id) ?? null;
        const rawBaseSoc = rawSnapshot
            ? (rawSnapshot.unclampedSocPct ?? rawSnapshot.socPct)
            : (params.socByJob.get(car.id)?.socPct ?? settings.initialStateOfCharge);
        let unclampedCurrentSoc = rawBaseSoc;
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
                unclampedCurrentSoc = rawBaseSoc - baselineDropPct;
            }
        }
        const totalAddedWallKwh = addedWallByCar.get(car.id) ?? runsForPrompt[0].addedWallKwh;
        const addedBatteryKwh = totalAddedWallKwh * driving.chargingEfficiency;
        const deltaPct = settings.capacityKwh > 0 ? (addedBatteryKwh / settings.capacityKwh) * 100 : 0;
        const rawUnclampedSoc = Math.round((unclampedCurrentSoc + deltaPct) * 100) / 100;
        const estimatedSocPct = snapCarCharge(Math.max(0, Math.min(100, rawUnclampedSoc)));
        return {
            vehicleJobId: car.id,
            vehicleName: car.name,
            estimatedSocPct,
            ...(rawUnclampedSoc < 0 ? { unclampedSocPct: rawUnclampedSoc } : {}),
        };
    });

    const primaryCandidate = candidates.find(c => c.vehicleJobId === primaryCar.id) ?? candidates[0];
    const primaryAddedWallKwh = addedWallByCar.get(primaryCandidate.vehicleJobId) ?? runsForPrompt[0].addedWallKwh;
    return {
        vehicleJobId: primaryCandidate.vehicleJobId,
        vehicleName: primaryCandidate.vehicleName,
        addedWallKwh: roundOne(primaryAddedWallKwh),
        estimatedSocPct: primaryCandidate.estimatedSocPct,
        chargeEndedAt: new Date(promptEndedAtMs).toISOString(),
        candidates,
    };
}
