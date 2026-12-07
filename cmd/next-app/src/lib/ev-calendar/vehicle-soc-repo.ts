import type { Pool } from 'pg';
import { pool as defaultPool } from '../db';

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
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recordedAt: string;
}

export interface RecordVehicleSocInput {
    socPct: number;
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
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recorded_at: Date;
}

const mapRow = (row: RawSnapshotRow): VehicleSocSnapshot => ({
    id: Number(row.id),
    vehicleJobId: row.vehicle_job_id,
    socPct: Number(row.soc_pct),
    source: row.source,
    confidence: row.confidence,
    recordedAt: row.recorded_at.toISOString(),
});

export class VehicleSocRepo {
    constructor(private readonly db: Pool = defaultPool) {}

    /** Records a snapshot for a car job on the site; null when the job is not a car on this site. */
    async record(siteId: string, vehicleJobId: string, input: RecordVehicleSocInput): Promise<VehicleSocSnapshot | null> {
        if (!Number.isFinite(input.socPct) || input.socPct < 0 || input.socPct > 100) {
            throw new VehicleSocValidationError('Charge must be between 0% and 100%.');
        }
        if (!VEHICLE_SOC_SOURCES.includes(input.source)) throw new VehicleSocValidationError('Unknown charge source.');
        if (!VEHICLE_SOC_CONFIDENCES.includes(input.confidence)) throw new VehicleSocValidationError('Unknown charge confidence.');
        if (!Number.isFinite(input.recordedAt.getTime())) throw new VehicleSocValidationError('Invalid time.');
        const res = await this.db.query<RawSnapshotRow>(
            `INSERT INTO "VehicleSocSnapshot" (site_id, vehicle_job_id, soc_pct, source, confidence, recorded_at)
             SELECT $1, $2, $3, $4, $5, $6
             WHERE EXISTS (SELECT 1 FROM "SiteLoadProfile" WHERE site_id = $1 AND id = $2 AND kind = 'car')
             RETURNING id, vehicle_job_id, soc_pct, source, confidence, recorded_at`,
            [siteId, vehicleJobId, input.socPct, input.source, input.confidence, input.recordedAt],
        );
        return res.rows[0] ? mapRow(res.rows[0]) : null;
    }

    /** The most recent snapshot by recorded time, or null. Phase 2's `getVehicleCurrentSoc` starts here. */
    async latest(siteId: string, vehicleJobId: string): Promise<VehicleSocSnapshot | null> {
        const res = await this.db.query<RawSnapshotRow>(
            `SELECT id, vehicle_job_id, soc_pct, source, confidence, recorded_at
             FROM "VehicleSocSnapshot"
             WHERE site_id = $1 AND vehicle_job_id = $2
             ORDER BY recorded_at DESC, id DESC
             LIMIT 1`,
            [siteId, vehicleJobId],
        );
        return res.rows[0] ? mapRow(res.rows[0]) : null;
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
