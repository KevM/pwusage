import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from '../db';
import { resolveCarDrivingSettings, type SiteLoadProfile } from '../smart-shift-jobs';

// State-of-charge snapshots per EV job. v1 writes manual and estimated anchors; v2 telemetry
// (WiCAN Pro, Home Assistant, Shortcuts, Tesla vehicle API) writes measured ones through the same
// table, so the planner reads one interface whatever the source.

export const VEHICLE_SOC_SOURCES = [
    'manual', 'detected_charge', 'estimated_drift', 'wican_webhook', 'tesla_vehicle', 'other_webhook',
] as const;
export type VehicleSocSource = (typeof VEHICLE_SOC_SOURCES)[number];

export const VEHICLE_SOC_CONFIDENCES = ['measured', 'anchored', 'estimated'] as const;
export type VehicleSocConfidence = (typeof VEHICLE_SOC_CONFIDENCES)[number];

export interface VehicleSocSnapshot {
    id: number;
    vehicleJobId: string;
    socPct: number;
    /** Pre-clamp SoC trajectory (may be < 0) so unconfirmed charging reconciles against full driving deductions. */
    unclampedSocPct?: number | null;
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recordedAt: string;
}

export interface VehicleCurrentSoc {
    socPct: number;
    /** Preserved pre-clamp SoC when < 0 so settings boundaries don't discard unconfirmed-charge deficits. */
    unclampedSocPct?: number | null;
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recordedAt: string;
}

export interface RecordVehicleSocInput {
    socPct: number;
    unclampedSocPct?: number | null;
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recordedAt: Date;
}

export class VehicleSocValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'VehicleSocValidationError';
    }
}

interface RawSnapshotRow {
    id: string | number;
    vehicle_job_id: string;
    soc_pct: number | string;
    unclamped_soc_pct?: number | string | null;
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recorded_at: Date;
}

const MS_PER_DAY = 86_400_000;
const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

const mapRow = (row: RawSnapshotRow): VehicleSocSnapshot => ({
    id: Number(row.id),
    vehicleJobId: row.vehicle_job_id,
    socPct: Number(row.soc_pct),
    unclampedSocPct: row.unclamped_soc_pct === null || row.unclamped_soc_pct === undefined
        ? null
        : Number(row.unclamped_soc_pct),
    source: row.source,
    confidence: row.confidence,
    recordedAt: row.recorded_at.toISOString(),
});

/**
 * Pure current-SoC resolver: starts from the latest snapshot (or the car job's manual setting)
 * and applies any unrecorded prorated `dailyBaselineMiles` drift since `recordedAt`.
 */
export function resolveVehicleCurrentSoc(
    job: Pick<SiteLoadProfile, 'carSettings' | 'updatedAt' | 'createdAt'>,
    latestSnapshot: VehicleSocSnapshot | null,
    now: Date = new Date(),
): VehicleCurrentSoc {
    const settings = job.carSettings;
    const capacityKwh = settings?.capacityKwh ?? 60;
    const fallbackSoc = settings?.initialStateOfCharge ?? 20;
    // Prefer `createdAt` when no `VehicleSocSnapshot` exists yet: edits to `initialStateOfCharge`
    // write a `manual` snapshot, whereas unrelated job edits (name, target charge, tags) advance
    // `updatedAt` and must not look like a newer current-charge measurement.
    const fallbackRecordedAt = job.createdAt ?? job.updatedAt ?? now.toISOString();

    if (!latestSnapshot) {
        return {
            socPct: fallbackSoc,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: fallbackRecordedAt,
        };
    }

    if (!settings) {
        return {
            socPct: latestSnapshot.socPct,
            source: latestSnapshot.source,
            confidence: latestSnapshot.confidence,
            recordedAt: latestSnapshot.recordedAt,
        };
    }

    const driving = resolveCarDrivingSettings(settings);
    const recordedMs = Date.parse(latestSnapshot.recordedAt);
    const elapsedDays = Number.isFinite(recordedMs) && now.getTime() > recordedMs
        ? (now.getTime() - recordedMs) / MS_PER_DAY
        : 0;

    const rawBase = latestSnapshot.unclampedSocPct ?? latestSnapshot.socPct;
    if (
        elapsedDays > 0
        && driving.dailyBaselineMiles > 0
        && driving.efficiencyMiPerKwh !== null
        && driving.efficiencyMiPerKwh > 0
        && capacityKwh > 0
    ) {
        const baselineBatteryKwh = (driving.dailyBaselineMiles * elapsedDays) / driving.efficiencyMiPerKwh;
        const dropPct = (baselineBatteryKwh / capacityKwh) * 100;
        if (dropPct >= 0.1) {
            const nextUnclamped = round(rawBase - dropPct, 2);
            return {
                socPct: Math.max(0, Math.min(100, round(nextUnclamped, 1))),
                ...(nextUnclamped < 0 ? { unclampedSocPct: nextUnclamped } : {}),
                source: latestSnapshot.confidence === 'measured' ? latestSnapshot.source : 'estimated_drift',
                confidence: latestSnapshot.confidence === 'measured' ? 'measured' : 'estimated',
                recordedAt: latestSnapshot.recordedAt,
            };
        }
    }

    return {
        socPct: latestSnapshot.socPct,
        ...(rawBase < 0 ? { unclampedSocPct: rawBase } : {}),
        source: latestSnapshot.source,
        confidence: latestSnapshot.confidence,
        recordedAt: latestSnapshot.recordedAt,
    };
}

type Queryable = Pick<Pool, 'query'> | PoolClient;

export async function insertVehicleSocSnapshot(
    db: Queryable,
    siteId: string,
    vehicleJobId: string,
    input: RecordVehicleSocInput,
): Promise<VehicleSocSnapshot | null> {
    if (!Number.isFinite(input.socPct) || input.socPct < 0 || input.socPct > 100) {
        throw new VehicleSocValidationError('Charge must be between 0% and 100%.');
    }
    if (!VEHICLE_SOC_SOURCES.includes(input.source)) throw new VehicleSocValidationError('Unknown charge source.');
    if (!VEHICLE_SOC_CONFIDENCES.includes(input.confidence)) throw new VehicleSocValidationError('Unknown charge confidence.');
    if (!Number.isFinite(input.recordedAt.getTime())) throw new VehicleSocValidationError('Invalid time.');
    const unclamped = input.unclampedSocPct !== undefined && input.unclampedSocPct !== null && Number.isFinite(input.unclampedSocPct)
        ? input.unclampedSocPct
        : null;
    const res = await db.query<RawSnapshotRow>(
        `INSERT INTO "VehicleSocSnapshot" (site_id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at)
         SELECT $1, $2, $3, $4, $5, $6, $7
         WHERE EXISTS (SELECT 1 FROM "SiteLoadProfile" WHERE site_id = $1 AND id = $2 AND kind = 'car')
         RETURNING id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at`,
        [siteId, vehicleJobId, input.socPct, unclamped, input.source, input.confidence, input.recordedAt],
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
}

export class VehicleSocRepo {
    constructor(private readonly db: Pool = defaultPool) {}

    /** Records a snapshot for a car job on the site; null when the job is not a car on this site. */
    async record(siteId: string, vehicleJobId: string, input: RecordVehicleSocInput): Promise<VehicleSocSnapshot | null> {
        return insertVehicleSocSnapshot(this.db, siteId, vehicleJobId, input);
    }

    /** The most recent snapshot by recorded time, or null. */
    async latest(siteId: string, vehicleJobId: string): Promise<VehicleSocSnapshot | null> {
        const res = await this.db.query<RawSnapshotRow>(
            `SELECT id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at
             FROM "VehicleSocSnapshot"
             WHERE site_id = $1 AND vehicle_job_id = $2
             ORDER BY recorded_at DESC, id DESC
             LIMIT 1`,
            [siteId, vehicleJobId],
        );
        return res.rows[0] ? mapRow(res.rows[0]) : null;
    }

    /** Latest snapshot per car job on the site in one query. */
    async latestBySite(siteId: string): Promise<Map<string, VehicleSocSnapshot>> {
        const res = await this.db.query<RawSnapshotRow>(
            `SELECT DISTINCT ON (vehicle_job_id) id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at
             FROM "VehicleSocSnapshot"
             WHERE site_id = $1
             ORDER BY vehicle_job_id, recorded_at DESC, id DESC`,
            [siteId],
        );
        return new Map(res.rows.map(row => [row.vehicle_job_id, mapRow(row)]));
    }

    /**
     * Latest confirmed anchor per car job (manual, detected charge, or measured telemetry —
     * never `estimated_drift`, which only deducts driving and must not suppress charge detection).
     */
    async latestConfirmedAnchorsBySite(siteId: string): Promise<Map<string, VehicleSocSnapshot>> {
        const res = await this.db.query<RawSnapshotRow>(
            `SELECT DISTINCT ON (vehicle_job_id) id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at
             FROM "VehicleSocSnapshot"
             WHERE site_id = $1 AND source <> 'estimated_drift'
             ORDER BY vehicle_job_id, recorded_at DESC, id DESC`,
            [siteId],
        );
        return new Map(res.rows.map(row => [row.vehicle_job_id, mapRow(row)]));
    }

    /** Unified current-SoC getter used by planner and UI (v1 estimated + v2 measured seam). */
    async getVehicleCurrentSoc(
        siteId: string,
        job: Pick<SiteLoadProfile, 'id' | 'carSettings' | 'updatedAt' | 'createdAt'>,
        now: Date = new Date(),
    ): Promise<VehicleCurrentSoc> {
        const latestSnapshot = await this.latest(siteId, job.id);
        return resolveVehicleCurrentSoc(job, latestSnapshot, now);
    }

    async getDismissedChargeEndedAt(siteId: string): Promise<Date | null> {
        const res = await this.db.query<{ charge_ended_at: Date }>(
            'SELECT charge_ended_at FROM "SiteDetectedChargeDismissal" WHERE site_id = $1',
            [siteId],
        );
        return res.rows[0]?.charge_ended_at ?? null;
    }

    async dismissDetectedCharge(siteId: string, chargeEndedAt: Date): Promise<void> {
        if (!Number.isFinite(chargeEndedAt.getTime())) {
            throw new VehicleSocValidationError('Invalid charge timestamp.');
        }
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            await client.query(`SELECT pg_advisory_xact_lock(hashtext('ev_detected_charge:' || $1))`, [siteId]);
            await client.query(
                `INSERT INTO "SiteDetectedChargeDismissal" (site_id, charge_ended_at, dismissed_at)
                 VALUES ($1, $2, now())
                 ON CONFLICT (site_id) DO UPDATE
                 SET charge_ended_at = GREATEST("SiteDetectedChargeDismissal".charge_ended_at, EXCLUDED.charge_ended_at),
                     dismissed_at = now()`,
                [siteId, chargeEndedAt],
            );
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    /**
     * Serializes detected-charge confirmation per site via a PostgreSQL transaction advisory lock
     * and atomically validates, consumes the run, inserts the `detected_charge` snapshot, and
     * supersedes uncorrected drift snapshots so two concurrent clients can never credit the same
     * charging session to two different vehicles.
     */
    async confirmDetectedChargeAtomically(
        siteId: string,
        vehicleJobId: string,
        input: {
            requestedChargeEndedAt: Date | null;
            recordedAt: Date;
            resolveProposal: () => Promise<{ socPct: number; unclampedSocPct?: number | null; chargeEndedAt: Date } | null>;
        },
    ): Promise<{ claimed: boolean; snapshot: VehicleSocSnapshot | null; socPct: number | null; notFound?: boolean }> {
        if (!Number.isFinite(input.recordedAt.getTime())) {
            throw new VehicleSocValidationError('Invalid time.');
        }
        if (input.requestedChargeEndedAt && !Number.isFinite(input.requestedChargeEndedAt.getTime())) {
            throw new VehicleSocValidationError('Invalid charge timestamp.');
        }
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            await client.query(`SELECT pg_advisory_xact_lock(hashtext('ev_detected_charge:' || $1))`, [siteId]);

            const dismissalRes = await client.query<{ charge_ended_at: Date }>(
                'SELECT charge_ended_at FROM "SiteDetectedChargeDismissal" WHERE site_id = $1',
                [siteId],
            );
            const dismissedThrough = dismissalRes.rows[0]?.charge_ended_at ?? null;
            if (
                dismissedThrough
                && input.requestedChargeEndedAt
                && dismissedThrough.getTime() >= input.requestedChargeEndedAt.getTime()
            ) {
                await client.query('COMMIT');
                return { claimed: false, snapshot: null, socPct: null };
            }

            const proposal = await input.resolveProposal();
            if (!proposal) {
                await client.query('COMMIT');
                return { claimed: false, snapshot: null, socPct: null };
            }
            if (dismissedThrough && dismissedThrough.getTime() >= proposal.chargeEndedAt.getTime()) {
                await client.query('COMMIT');
                return { claimed: false, snapshot: null, socPct: null };
            }

            const snapshot = await insertVehicleSocSnapshot(client, siteId, vehicleJobId, {
                socPct: proposal.socPct,
                unclampedSocPct: proposal.unclampedSocPct ?? null,
                source: 'detected_charge',
                confidence: 'anchored',
                recordedAt: input.recordedAt,
            });
            if (!snapshot) {
                await client.query('ROLLBACK');
                return { claimed: false, snapshot: null, socPct: null, notFound: true };
            }

            await client.query(
                `DELETE FROM "VehicleSocSnapshot"
                 WHERE site_id = $1 AND vehicle_job_id = $2
                   AND source = 'estimated_drift' AND recorded_at >= $3`,
                [siteId, vehicleJobId, proposal.chargeEndedAt],
            );
            await client.query(
                `INSERT INTO "SiteDetectedChargeDismissal" (site_id, charge_ended_at, dismissed_at)
                 VALUES ($1, $2, now())
                 ON CONFLICT (site_id) DO UPDATE
                 SET charge_ended_at = GREATEST("SiteDetectedChargeDismissal".charge_ended_at, EXCLUDED.charge_ended_at),
                     dismissed_at = now()`,
                [siteId, proposal.chargeEndedAt],
            );

            await client.query('COMMIT');
            return { claimed: true, snapshot, socPct: proposal.socPct };
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    /** Removes uncorrected `estimated_drift` snapshots at/after a confirmed anchor so the anchor wins. */
    async supersedeDriftSnapshotsAfter(siteId: string, vehicleJobId: string, atOrAfter: Date): Promise<number> {
        const res = await this.db.query(
            `DELETE FROM "VehicleSocSnapshot"
             WHERE site_id = $1 AND vehicle_job_id = $2
               AND source = 'estimated_drift' AND recorded_at >= $3`,
            [siteId, vehicleJobId, atOrAfter],
        );
        return res.rowCount ?? 0;
    }

    /** Deletes snapshots recorded before `before`, keeping each car's latest; returns the count removed. */
    async prune(siteId: string, before: Date): Promise<number> {
        const res = await this.db.query(
            `DELETE FROM "VehicleSocSnapshot" s
             WHERE s.site_id = $1 AND s.recorded_at < $2
               AND s.id <> (
                 SELECT latest.id FROM "VehicleSocSnapshot" latest
                 WHERE latest.site_id = s.site_id AND latest.vehicle_job_id = s.vehicle_job_id
                 ORDER BY latest.recorded_at DESC, latest.id DESC LIMIT 1)`,
            [siteId, before],
        );
        return res.rowCount ?? 0;
    }
}
