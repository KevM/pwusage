import type { Pool, PoolClient, QueryResult } from 'pg';
import { pool } from './db';
import type { DetectedSolarLayoutDTO, SolarLayoutDetectOutput } from './solar-layout-wasm';

export type LocationSource = 'estimated' | 'device' | 'searched' | 'map';
export type SolarLayoutRowStatus = 'pending' | 'detected' | 'not-enough-history' | 'low-confidence' | 'failed';

export const CURRENT_SOLAR_DETECTOR_VERSION = 2;

export interface ManualSolarFace {
  label?: string;
  panelCount: number;
  panelWatts: number;
  azimuthDegrees?: number;
  tiltDegrees?: number;
}

export interface ManualSolarSystem {
  label?: string;
  installMonth?: number;
  installYear?: number;
  inverterAcKw?: number;
  faces: ManualSolarFace[];
}

export interface ManualSolarLayout {
  systems: ManualSolarSystem[];
}

export interface SiteSolarLayoutRow {
  siteId: string;
  latitude: number | null;
  longitude: number | null;
  locationSource: LocationSource | null;
  locationSetAt: Date | null;
  result: DetectedSolarLayoutDTO | null;
  status: SolarLayoutRowStatus;
  detectedAt: Date | null;
  attemptedAt: Date | null;
  detectorVersion: number | null;
  resultLatitude: number | null;
  resultLongitude: number | null;
  resultLocationSource: LocationSource | null;
  manualLayout: ManualSolarLayout | null;
  manualSetAt: Date | null;
  revealOwed: boolean;
  lastForecastRequestedAt?: Date | null;
  updatedAt: Date;
}

interface RawSolarLayoutRow {
  site_id: string;
  latitude: string | number | null;
  longitude: string | number | null;
  location_source: LocationSource | null;
  location_set_at: Date | string | null;
  result: DetectedSolarLayoutDTO | null;
  status: SolarLayoutRowStatus;
  detected_at: Date | string | null;
  attempted_at: Date | string | null;
  detector_version: number | null;
  result_latitude: string | number | null;
  result_longitude: string | number | null;
  result_location_source: LocationSource | null;
  manual_layout: ManualSolarLayout | null;
  manual_set_at: Date | string | null;
  reveal_owed: boolean;
  last_forecast_requested_at?: Date | string | null;
  updated_at: Date | string;
}

export class SolarLayoutValidationError extends Error {}

export function roundCoord(value: number): number {
  if (!Number.isFinite(value)) {
    throw new SolarLayoutValidationError('Coordinates must be finite numbers.');
  }
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function validateCoordinates(latitude: unknown, longitude: unknown): { latitude: number; longitude: number } {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    throw new SolarLayoutValidationError('Latitude and longitude must be numbers.');
  }
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new SolarLayoutValidationError('Latitude must be between -90 and 90.');
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new SolarLayoutValidationError('Longitude must be between -180 and 180.');
  }
  return {
    latitude: roundCoord(latitude),
    longitude: roundCoord(longitude),
  };
}

export function validateLocationSource(source: unknown): LocationSource {
  if (source === 'estimated' || source === 'device' || source === 'searched' || source === 'map') {
    return source;
  }
  throw new SolarLayoutValidationError('Invalid location source.');
}

function cleanLabel(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new SolarLayoutValidationError('Label must be a string.');
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 80) throw new SolarLayoutValidationError('Label must be 80 characters or fewer.');
  return trimmed;
}

export function validateManualSolarLayout(input: unknown): ManualSolarLayout {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SolarLayoutValidationError('Manual solar layout must be an object.');
  }
  const systemsRaw = (input as Record<string, unknown>).systems;
  if (!Array.isArray(systemsRaw) || systemsRaw.length === 0 || systemsRaw.length > 10) {
    throw new SolarLayoutValidationError('Include between 1 and 10 solar systems.');
  }

  const systems: ManualSolarSystem[] = systemsRaw.map(sysRaw => {
    if (!sysRaw || typeof sysRaw !== 'object' || Array.isArray(sysRaw)) {
      throw new SolarLayoutValidationError('Each solar system must be an object.');
    }
    const sys = sysRaw as Record<string, unknown>;
    const label = cleanLabel(sys.label);

    let installMonth: number | undefined;
    if (sys.installMonth !== undefined && sys.installMonth !== null) {
      if (typeof sys.installMonth !== 'number' || !Number.isInteger(sys.installMonth) || sys.installMonth < 1 || sys.installMonth > 12) {
        throw new SolarLayoutValidationError('Install month must be between 1 and 12.');
      }
      installMonth = sys.installMonth;
    }

    let installYear: number | undefined;
    if (sys.installYear !== undefined && sys.installYear !== null) {
      if (typeof sys.installYear !== 'number' || !Number.isInteger(sys.installYear) || sys.installYear < 1990 || sys.installYear > 2100) {
        throw new SolarLayoutValidationError('Install year must be between 1990 and 2100.');
      }
      installYear = sys.installYear;
    }

    let inverterAcKw: number | undefined;
    if (sys.inverterAcKw !== undefined && sys.inverterAcKw !== null) {
      if (typeof sys.inverterAcKw !== 'number' || !Number.isFinite(sys.inverterAcKw) || sys.inverterAcKw <= 0 || sys.inverterAcKw > 500) {
        throw new SolarLayoutValidationError('Inverter AC kW must be a positive number.');
      }
      inverterAcKw = sys.inverterAcKw;
    }

    if (!Array.isArray(sys.faces) || sys.faces.length === 0 || sys.faces.length > 20) {
      throw new SolarLayoutValidationError('Each system must have between 1 and 20 roof faces.');
    }

    const faces: ManualSolarFace[] = sys.faces.map(faceRaw => {
      if (!faceRaw || typeof faceRaw !== 'object' || Array.isArray(faceRaw)) {
        throw new SolarLayoutValidationError('Each roof face must be an object.');
      }
      const face = faceRaw as Record<string, unknown>;
      const faceLabel = cleanLabel(face.label);

      if (typeof face.panelCount !== 'number' || !Number.isInteger(face.panelCount) || face.panelCount <= 0 || face.panelCount > 10_000) {
        throw new SolarLayoutValidationError('Panel count must be a positive whole number.');
      }
      if (typeof face.panelWatts !== 'number' || !Number.isFinite(face.panelWatts) || face.panelWatts <= 0 || face.panelWatts > 5_000) {
        throw new SolarLayoutValidationError('Panel watts must be a positive number.');
      }

      let azimuthDegrees: number | undefined;
      if (face.azimuthDegrees !== undefined && face.azimuthDegrees !== null) {
        if (typeof face.azimuthDegrees !== 'number' || !Number.isFinite(face.azimuthDegrees) || face.azimuthDegrees < 0 || face.azimuthDegrees > 360) {
          throw new SolarLayoutValidationError('Azimuth must be between 0 and 360 degrees.');
        }
        azimuthDegrees = face.azimuthDegrees;
      }

      let tiltDegrees: number | undefined;
      if (face.tiltDegrees !== undefined && face.tiltDegrees !== null) {
        if (typeof face.tiltDegrees !== 'number' || !Number.isFinite(face.tiltDegrees) || face.tiltDegrees < 0 || face.tiltDegrees > 90) {
          throw new SolarLayoutValidationError('Tilt must be between 0 and 90 degrees.');
        }
        tiltDegrees = face.tiltDegrees;
      }

      return {
        ...(faceLabel ? { label: faceLabel } : {}),
        panelCount: face.panelCount,
        panelWatts: face.panelWatts,
        ...(azimuthDegrees !== undefined ? { azimuthDegrees } : {}),
        ...(tiltDegrees !== undefined ? { tiltDegrees } : {}),
      };
    });

    return {
      ...(label ? { label } : {}),
      ...(installMonth !== undefined ? { installMonth } : {}),
      ...(installYear !== undefined ? { installYear } : {}),
      ...(inverterAcKw !== undefined ? { inverterAcKw } : {}),
      faces,
    };
  });

  return { systems };
}

function toNullableNum(value: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
}

function mapRow(row: RawSolarLayoutRow): SiteSolarLayoutRow {
  return {
    siteId: row.site_id,
    latitude: toNullableNum(row.latitude),
    longitude: toNullableNum(row.longitude),
    locationSource: row.location_source ?? null,
    locationSetAt: toNullableDate(row.location_set_at),
    result: row.result ?? null,
    status: row.status,
    detectedAt: toNullableDate(row.detected_at),
    attemptedAt: toNullableDate(row.attempted_at),
    detectorVersion: row.detector_version === null ? null : Number(row.detector_version),
    resultLatitude: toNullableNum(row.result_latitude),
    resultLongitude: toNullableNum(row.result_longitude),
    resultLocationSource: row.result_location_source ?? null,
    manualLayout: row.manual_layout ?? null,
    manualSetAt: toNullableDate(row.manual_set_at),
    revealOwed: Boolean(row.reveal_owed),
    lastForecastRequestedAt: toNullableDate(row.last_forecast_requested_at),
    updatedAt: toNullableDate(row.updated_at) ?? new Date(),
  };
}

export class SolarLayoutRepo {
  constructor(private readonly db: Pool = pool) {}

  /**
   * Runs a layout write and, when it changed a row, deletes that site's
   * `SolarForecastCache` row in the same transaction. The forecast read path
   * trusts a fresh cache row without re-reading the layout, so every write that
   * can change `computeForecastConfiguration` output must go through here.
   * The layout row stays locked until commit, so a concurrent guarded
   * `upsertCache` either committed first (and is deleted here) or sees the new
   * `updated_at` and writes nothing.
   */
  private async writeAndInvalidateForecast(
    siteId: string,
    write: (client: PoolClient) => Promise<QueryResult<RawSolarLayoutRow>>,
  ): Promise<QueryResult<RawSolarLayoutRow>> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const result = await write(client);
      if (result.rows[0]) {
        await client.query('DELETE FROM "SolarForecastCache" WHERE site_id = $1', [siteId]);
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getBySiteId(siteId: string): Promise<SiteSolarLayoutRow | null> {
    const res = await this.db.query<RawSolarLayoutRow>(
      'SELECT * FROM "SiteSolarLayout" WHERE site_id = $1',
      [siteId],
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async setLocation(
    siteId: string,
    location: { latitude: number; longitude: number; source: LocationSource },
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow> {
    const { latitude, longitude } = validateCoordinates(location.latitude, location.longitude);
    const source = validateLocationSource(location.source);
    const existing = await this.getBySiteId(siteId);
    const coordsChanged =
      !existing || existing.latitude !== latitude || existing.longitude !== longitude;

    if (!existing) {
      const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
        `INSERT INTO "SiteSolarLayout" (
           site_id, latitude, longitude, location_source, location_set_at, status, updated_at
         ) VALUES ($1, $2, $3, $4, $5, 'pending', $5)
         RETURNING *`,
        [siteId, latitude, longitude, source, now],
      ));
      return mapRow(res.rows[0]);
    }

    if (coordsChanged) {
      const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
        `UPDATE "SiteSolarLayout"
         SET latitude = $2,
             longitude = $3,
             location_source = $4,
             location_set_at = $5,
             result = NULL,
             status = 'pending',
             detected_at = NULL,
             attempted_at = NULL,
             detector_version = NULL,
             result_latitude = NULL,
             result_longitude = NULL,
             result_location_source = NULL,
             reveal_owed = false,
             updated_at = $5
         WHERE site_id = $1
         RETURNING *`,
        [siteId, latitude, longitude, source, now],
      ));
      return mapRow(res.rows[0]);
    }

    const res = await this.db.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET location_source = $2,
           location_set_at = $3,
           updated_at = $3
       WHERE site_id = $1
       RETURNING *`,
      [siteId, source, now],
    );
    // Same coordinates: only source/timestamp change, nothing the forecast
    // configuration reads, so the cached forecast stays valid.
    return mapRow(res.rows[0]);
  }

  async clearLocation(siteId: string, now: Date = new Date()): Promise<SiteSolarLayoutRow | null> {
    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET latitude = NULL,
           longitude = NULL,
           location_source = NULL,
           location_set_at = NULL,
           result = NULL,
           status = 'pending',
           detected_at = NULL,
           attempted_at = NULL,
           detector_version = NULL,
           result_latitude = NULL,
           result_longitude = NULL,
           result_location_source = NULL,
           reveal_owed = false,
           updated_at = $2
       WHERE site_id = $1
       RETURNING *`,
      [siteId, now],
    ));
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async saveDetectionResult(
    siteId: string,
    expectedCoords: { latitude: number; longitude: number; locationSource: LocationSource | null },
    output: SolarLayoutDetectOutput,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow | null> {
    const lat = roundCoord(expectedCoords.latitude);
    const lon = roundCoord(expectedCoords.longitude);
    const status: SolarLayoutRowStatus = output.result.status;
    const hasUsable = Boolean(output.forecastLayout);

    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET result = $4::jsonb,
           status = $5,
           detected_at = CASE WHEN $6 THEN $7 ELSE detected_at END,
           attempted_at = $7,
           detector_version = $8,
           result_latitude = $2,
           result_longitude = $3,
           result_location_source = $9,
           reveal_owed = CASE
             WHEN $6 AND (status <> 'detected' OR result IS NULL) THEN true
             ELSE reveal_owed
           END,
           updated_at = $7
       WHERE site_id = $1
         AND latitude = $2
         AND longitude = $3
       RETURNING *`,
      [
        siteId,
        lat,
        lon,
        JSON.stringify(output.result),
        status,
        hasUsable,
        now,
        CURRENT_SOLAR_DETECTOR_VERSION,
        expectedCoords.locationSource,
      ],
    ));
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async saveDetectionFailure(
    siteId: string,
    expectedCoords: { latitude: number; longitude: number; locationSource: LocationSource | null },
    status: Exclude<SolarLayoutRowStatus, 'pending' | 'detected'>,
    result: DetectedSolarLayoutDTO | null,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow | null> {
    const lat = roundCoord(expectedCoords.latitude);
    const lon = roundCoord(expectedCoords.longitude);

    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET result = $4::jsonb,
           status = $5,
           attempted_at = $6,
           detector_version = $7,
           result_latitude = $2,
           result_longitude = $3,
           result_location_source = $8,
           updated_at = $6
       WHERE site_id = $1
         AND latitude = $2
         AND longitude = $3
       RETURNING *`,
      [
        siteId,
        lat,
        lon,
        result ? JSON.stringify(result) : null,
        status,
        now,
        CURRENT_SOLAR_DETECTOR_VERSION,
        expectedCoords.locationSource,
      ],
    ));
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async setManualLayout(
    siteId: string,
    layout: ManualSolarLayout | null,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow> {
    const validated = layout === null ? null : validateManualSolarLayout(layout);
    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `INSERT INTO "SiteSolarLayout" (site_id, manual_layout, manual_set_at, updated_at)
       VALUES ($1, $2::jsonb, $3, $3)
       ON CONFLICT (site_id) DO UPDATE SET
         manual_layout = EXCLUDED.manual_layout,
         manual_set_at = EXCLUDED.manual_set_at,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [siteId, validated ? JSON.stringify(validated) : null, now],
    ));
    return mapRow(res.rows[0]);
  }

  async acknowledgeReveal(siteId: string): Promise<void> {
    await this.db.query(
      `UPDATE "SiteSolarLayout"
       SET reveal_owed = false,
           updated_at = now()
       WHERE site_id = $1 AND reveal_owed = true`,
      [siteId],
    );
  }
}
