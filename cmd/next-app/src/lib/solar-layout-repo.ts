import type { Pool, PoolClient, QueryResult } from 'pg';
import { pool } from './db';
import type {
  DetectedSolarLayoutDTO,
  DetectedSolarLayoutShortfall,
  DetectedSolarLayoutStatus,
  DetectedSolarPlane,
  SolarLayoutDetectOutput,
} from './solar-layout-wasm';
import { isUsableDetectedResult } from './solar-system-presentation';

export type LocationSource = 'estimated' | 'device' | 'searched' | 'map';
export type SolarLayoutRowStatus = 'pending' | 'detected' | 'not-enough-history' | 'low-confidence' | 'failed';

export const CURRENT_SOLAR_DETECTOR_VERSION = 2;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_8601_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export interface ManualSolarFace {
  id?: string;
  label?: string;
  panelCount: number;
  panelWatts: number;
  azimuthDegrees?: number;
  tiltDegrees?: number;
}

export interface ManualSolarSystem {
  id?: string;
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

function cleanId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new SolarLayoutValidationError('Id must be a string.');
  const lowered = value.toLowerCase();
  if (!UUID_PATTERN.test(lowered)) throw new SolarLayoutValidationError('Id must be a UUID.');
  return lowered;
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SolarLayoutValidationError(message);
  }
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new SolarLayoutValidationError(message);
  return value;
}

function nonNegativeInteger(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new SolarLayoutValidationError(message);
  }
  return value;
}

function optionalNullableString(value: unknown, message: string): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') throw new SolarLayoutValidationError(message);
  return value;
}

function finiteRange(value: unknown, message: string): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new SolarLayoutValidationError(message);
  return [finiteNumber(value[0], message), finiteNumber(value[1], message)];
}

const DETECTED_STATUSES: readonly DetectedSolarLayoutStatus[] = [
  'detected',
  'low-confidence',
  'not-enough-history',
  'failed',
];

const DETECTED_SHORTFALLS: readonly DetectedSolarLayoutShortfall[] = [
  'few-producing-days',
  'no-daylight-production',
  'few-clear-samples',
  'few-usable-clear-days',
  'no-plane-fit',
];

function validateDetectedPlane(input: unknown): DetectedSolarPlane {
  const plane = asRecord(input, 'Each detected plane must be an object.');
  const azimuth = finiteNumber(plane.azimuth, 'Azimuth must be between 0 and 360 degrees.');
  if (azimuth < 0 || azimuth > 360) throw new SolarLayoutValidationError('Azimuth must be between 0 and 360 degrees.');
  const tilt = finiteNumber(plane.tilt, 'Tilt must be between 0 and 90 degrees.');
  if (tilt < 0 || tilt > 90) throw new SolarLayoutValidationError('Tilt must be between 0 and 90 degrees.');
  const dcKwp = finiteNumber(plane.dcKwp, 'Plane capacity must be a positive number.');
  if (dcKwp <= 0) throw new SolarLayoutValidationError('Plane capacity must be a positive number.');
  const effectiveKw = finiteNumber(plane.effectiveKw, 'Plane effective kW must be zero or more.');
  if (effectiveKw < 0) throw new SolarLayoutValidationError('Plane effective kW must be zero or more.');
  return {
    azimuth,
    tilt,
    dcKwp,
    effectiveKw,
    azimuthRange90: finiteRange(plane.azimuthRange90, 'Azimuth range must be two numbers.'),
    tiltRange90: finiteRange(plane.tiltRange90, 'Tilt range must be two numbers.'),
  };
}

const MAX_DETECTED_REASONS = 32;
const MAX_DETECTED_REASON_LENGTH = 200;
const DETECTED_CONFIDENCES: readonly string[] = ['high', 'medium', 'low'];
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates a Wasm detect result from an untrusted upload. Plane bounds match
 * Swift `SolarLayoutPlane.isValid`. Plane count is 0-3, and 1-3 when detected.
 */
export function validateDetectedResult(input: unknown): DetectedSolarLayoutDTO {
  const result = asRecord(input, 'Detection result must be an object.');
  const status = DETECTED_STATUSES.find(candidate => candidate === result.status);
  if (!status) throw new SolarLayoutValidationError('Invalid detection status.');

  if (!Array.isArray(result.planes) || result.planes.length > 3) {
    throw new SolarLayoutValidationError('Include between 0 and 3 planes.');
  }
  if (status === 'detected' && result.planes.length === 0) {
    throw new SolarLayoutValidationError('A detected result needs 1 to 3 planes.');
  }
  const planes = result.planes.map(validateDetectedPlane);

  if (!Array.isArray(result.reasons) || !result.reasons.every(reason => typeof reason === 'string')) {
    throw new SolarLayoutValidationError('Reasons must be an array of strings.');
  }
  if (result.reasons.length > MAX_DETECTED_REASONS || result.reasons.some(reason => reason.length > MAX_DETECTED_REASON_LENGTH)) {
    throw new SolarLayoutValidationError(
      `Include at most ${MAX_DETECTED_REASONS} reasons of ${MAX_DETECTED_REASON_LENGTH} characters.`,
    );
  }

  const confidence = optionalNullableString(result.confidence, 'Confidence must be a string.');
  if (confidence !== undefined && confidence !== null && !DETECTED_CONFIDENCES.includes(confidence)) {
    throw new SolarLayoutValidationError('Confidence must be high, medium or low.');
  }
  const firstDay = optionalNullableString(result.firstDay, 'First day must be a string.');
  const lastDay = optionalNullableString(result.lastDay, 'Last day must be a string.');
  for (const day of [firstDay, lastDay]) {
    if (day !== undefined && day !== null && !DAY_PATTERN.test(day)) {
      throw new SolarLayoutValidationError('Days must use the YYYY-MM-DD format.');
    }
  }

  const shortfall = result.shortfall;
  if (shortfall !== undefined && shortfall !== null && !DETECTED_SHORTFALLS.includes(shortfall as DetectedSolarLayoutShortfall)) {
    throw new SolarLayoutValidationError('Invalid shortfall.');
  }

  const acClipKw = result.acClipKw;
  if (acClipKw !== undefined && acClipKw !== null && (typeof acClipKw !== 'number' || !Number.isFinite(acClipKw) || acClipKw <= 0)) {
    throw new SolarLayoutValidationError('AC clip kW must be a positive number.');
  }

  return {
    status,
    confidence,
    acClipKw: acClipKw as number | null | undefined,
    reasons: result.reasons,
    planes,
    historyDays: nonNegativeInteger(result.historyDays, 'History days must be a non-negative whole number.'),
    clearDays: nonNegativeInteger(result.clearDays, 'Clear days must be a non-negative whole number.'),
    firstDay,
    lastDay,
    shortfall: shortfall as DetectedSolarLayoutShortfall | null | undefined,
  };
}

export interface SolarSetupUpload {
  location?: { latitude: number; longitude: number; source: Exclude<LocationSource, 'estimated'> };
  manualLayout?: ManualSolarLayout;
  result?: {
    result: DetectedSolarLayoutDTO;
    detectedAt: Date;
    detectorVersion: number;
    resultLatitude: number;
    resultLongitude: number;
    resultLocationSource: LocationSource;
  };
}

export interface SolarSetupRejected {
  location?: string;
  manualLayout?: string;
  result?: string;
}

function validateUploadedResult(input: unknown): NonNullable<SolarSetupUpload['result']> {
  const result = asRecord(input, 'Detection upload must be an object.');
  if (typeof result.detectedAt !== 'string' || !ISO_8601_DATE_TIME_PATTERN.test(result.detectedAt)) {
    throw new SolarLayoutValidationError('detectedAt must be an ISO 8601 date-time.');
  }
  const detectedAt = new Date(result.detectedAt);
  if (Number.isNaN(detectedAt.getTime())) throw new SolarLayoutValidationError('detectedAt must be a valid date.');
  if (typeof result.detectorVersion !== 'number' || !Number.isInteger(result.detectorVersion)) {
    throw new SolarLayoutValidationError('Detector version must be a whole number.');
  }
  const coords = validateCoordinates(result.resultLatitude, result.resultLongitude);
  return {
    result: validateDetectedResult(result.result),
    detectedAt,
    detectorVersion: result.detectorVersion,
    resultLatitude: coords.latitude,
    resultLongitude: coords.longitude,
    resultLocationSource: validateLocationSource(result.resultLocationSource),
  };
}

function validateUploadedLocation(input: unknown): NonNullable<SolarSetupUpload['location']> {
  const location = asRecord(input, 'Location must be an object.');
  const coords = validateCoordinates(location.latitude, location.longitude);
  const source = validateLocationSource(location.source);
  if (source === 'estimated') throw new SolarLayoutValidationError('An uploaded location cannot be estimated.');
  return { ...coords, source };
}

/**
 * Validates the one-time solar setup upload from iOS. Each group (location,
 * manual layout, result) is validated on its own: an invalid group is dropped
 * and reported in `rejected`, the valid groups still apply. Only a body that is
 * not an object throws. Unknown top-level keys are ignored so newer clients can
 * send extra fields.
 */
export function validateSolarSetupUpload(input: unknown): { upload: SolarSetupUpload; rejected: SolarSetupRejected } {
  const body = asRecord(input, 'Solar setup upload must be an object.');
  const upload: SolarSetupUpload = {};
  const rejected: SolarSetupRejected = {};

  const groups: Array<{ key: keyof SolarSetupRejected; validate: (value: unknown) => void }> = [
    { key: 'location', validate: value => { upload.location = validateUploadedLocation(value); } },
    { key: 'manualLayout', validate: value => { upload.manualLayout = validateManualSolarLayout(value); } },
    { key: 'result', validate: value => { upload.result = validateUploadedResult(value); } },
  ];
  for (const { key, validate } of groups) {
    const value = body[key];
    if (value === undefined || value === null) continue;
    try {
      validate(value);
    } catch (error) {
      if (!(error instanceof SolarLayoutValidationError)) throw error;
      rejected[key] = error.message;
    }
  }

  return { upload, rejected };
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
    const id = cleanId(sys.id);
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
      const faceId = cleanId(face.id);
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
        ...(faceId ? { id: faceId } : {}),
        ...(faceLabel ? { label: faceLabel } : {}),
        panelCount: face.panelCount,
        panelWatts: face.panelWatts,
        ...(azimuthDegrees !== undefined ? { azimuthDegrees } : {}),
        ...(tiltDegrees !== undefined ? { tiltDegrees } : {}),
      };
    });

    return {
      ...(id ? { id } : {}),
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

/**
 * SQL form of `isUsableDetectedResult` over the stored row (old values inside an
 * UPDATE): detected, high or medium confidence, at least one plane.
 */
const STORED_RESULT_USABLE_SQL = `(
  status = 'detected'
  AND result IS NOT NULL
  AND result->>'status' = 'detected'
  AND result->>'confidence' IN ('high', 'medium')
  AND jsonb_typeof(result->'planes') = 'array'
  AND jsonb_array_length(result->'planes') > 0
)`;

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

  /**
   * Saves a detection output. A non-usable output never replaces a usable stored
   * result: only `attempted_at`, `detector_version` and `updated_at` move.
   * `reveal_owed` becomes true only on the transition from no usable result to a
   * usable one.
   */
  async saveDetectionResult(
    siteId: string,
    expectedCoords: { latitude: number; longitude: number; locationSource: LocationSource | null },
    output: SolarLayoutDetectOutput,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow | null> {
    const lat = roundCoord(expectedCoords.latitude);
    const lon = roundCoord(expectedCoords.longitude);
    const status: SolarLayoutRowStatus = output.result.status;
    const hasUsable = isUsableDetectedResult(output.result);
    const keep = `(NOT $6 AND ${STORED_RESULT_USABLE_SQL})`;

    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET result = CASE WHEN ${keep} THEN result ELSE $4::jsonb END,
           status = CASE WHEN ${keep} THEN status ELSE $5 END,
           detected_at = CASE WHEN $6 THEN $7 ELSE detected_at END,
           attempted_at = $7,
           detector_version = $8,
           result_latitude = CASE WHEN ${keep} THEN result_latitude ELSE $2 END,
           result_longitude = CASE WHEN ${keep} THEN result_longitude ELSE $3 END,
           result_location_source = CASE WHEN ${keep} THEN result_location_source ELSE $9 END,
           reveal_owed = CASE
             WHEN $6 AND NOT ${STORED_RESULT_USABLE_SQL} THEN true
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

  /** Saves a failed or non-detected attempt, never replacing a usable stored result. */
  async saveDetectionFailure(
    siteId: string,
    expectedCoords: { latitude: number; longitude: number; locationSource: LocationSource | null },
    status: Exclude<SolarLayoutRowStatus, 'pending' | 'detected'>,
    result: DetectedSolarLayoutDTO | null,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow | null> {
    const lat = roundCoord(expectedCoords.latitude);
    const lon = roundCoord(expectedCoords.longitude);
    const keep = STORED_RESULT_USABLE_SQL;

    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET result = CASE WHEN ${keep} THEN result ELSE $4::jsonb END,
           status = CASE WHEN ${keep} THEN status ELSE $5 END,
           attempted_at = $6,
           detector_version = $7,
           result_latitude = CASE WHEN ${keep} THEN result_latitude ELSE $2 END,
           result_longitude = CASE WHEN ${keep} THEN result_longitude ELSE $3 END,
           result_location_source = CASE WHEN ${keep} THEN result_location_source ELSE $8 END,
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

  /**
   * Merges a phone's one-time solar setup into the server row without ever
   * overwriting what the server already has. Each group (location, manual
   * layout, result) is applied independently; `updated_at` and the forecast
   * cache only change when at least one group is applied. The empty-row insert
   * followed by `FOR UPDATE` serializes concurrent uploads for a site.
   */
  async importSetup(
    siteId: string,
    upload: SolarSetupUpload,
    now: Date = new Date(),
  ): Promise<{
    row: SiteSolarLayoutRow;
    applied: { location: boolean; manualLayout: boolean; result: boolean };
  }> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO "SiteSolarLayout" (site_id, status) VALUES ($1, 'pending') ON CONFLICT (site_id) DO NOTHING`,
        [siteId],
      );
      const locked = await client.query<RawSolarLayoutRow>(
        'SELECT * FROM "SiteSolarLayout" WHERE site_id = $1 FOR UPDATE',
        [siteId],
      );
      const current = mapRow(locked.rows[0]);

      const applyLocation = current.latitude === null && upload.location !== undefined;
      const applyManual =
        current.manualLayout === null && current.manualSetAt === null && upload.manualLayout !== undefined;

      const location = applyLocation ? upload.location : undefined;
      const lat = location ? roundCoord(location.latitude) : current.latitude;
      const lon = location ? roundCoord(location.longitude) : current.longitude;

      const incoming = upload.result;
      // A usable upload fills in for any non-usable server result; a non-usable
      // upload (a stale failure) only applies when the server has no result at all.
      const resultToApply =
        incoming !== undefined &&
        (isUsableDetectedResult(incoming.result)
          ? !isUsableDetectedResult(current.status === 'detected' ? current.result : null)
          : current.result === null) &&
        lat !== null &&
        lon !== null &&
        roundCoord(lat) === roundCoord(incoming.resultLatitude) &&
        roundCoord(lon) === roundCoord(incoming.resultLongitude) &&
        incoming.detectorVersion === CURRENT_SOLAR_DETECTOR_VERSION
          ? incoming
          : undefined;
      const applyResult = resultToApply !== undefined;
      const manualToApply = applyManual ? upload.manualLayout : undefined;

      let row = current;
      if (applyLocation || applyManual || applyResult) {
        const updated = await client.query<RawSolarLayoutRow>(
          `UPDATE "SiteSolarLayout"
           SET latitude = CASE WHEN $2 THEN $3::numeric ELSE latitude END,
               longitude = CASE WHEN $2 THEN $4::numeric ELSE longitude END,
               location_source = CASE WHEN $2 THEN $5 ELSE location_source END,
               location_set_at = CASE WHEN $2 THEN $1::timestamptz ELSE location_set_at END,
               manual_layout = CASE WHEN $6 THEN $7::jsonb ELSE manual_layout END,
               manual_set_at = CASE WHEN $6 THEN $1::timestamptz ELSE manual_set_at END,
               result = CASE WHEN $8 THEN $9::jsonb ELSE result END,
               status = CASE WHEN $8 THEN $10 ELSE status END,
               detected_at = CASE WHEN $8 THEN $11::timestamptz ELSE detected_at END,
               attempted_at = CASE WHEN $8 THEN $1::timestamptz ELSE attempted_at END,
               detector_version = CASE WHEN $8 THEN $12::smallint ELSE detector_version END,
               result_latitude = CASE WHEN $8 THEN $13::numeric ELSE result_latitude END,
               result_longitude = CASE WHEN $8 THEN $14::numeric ELSE result_longitude END,
               result_location_source = CASE WHEN $8 THEN $15 ELSE result_location_source END,
               updated_at = $1::timestamptz
           WHERE site_id = $16
           RETURNING *`,
          [
            now,
            applyLocation,
            applyLocation ? lat : null,
            applyLocation ? lon : null,
            location ? location.source : null,
            applyManual,
            manualToApply ? JSON.stringify(manualToApply) : null,
            applyResult,
            resultToApply ? JSON.stringify(resultToApply.result) : null,
            resultToApply ? resultToApply.result.status : null,
            resultToApply ? resultToApply.detectedAt : null,
            resultToApply ? resultToApply.detectorVersion : null,
            resultToApply ? roundCoord(resultToApply.resultLatitude) : null,
            resultToApply ? roundCoord(resultToApply.resultLongitude) : null,
            resultToApply ? resultToApply.resultLocationSource : null,
            siteId,
          ],
        );
        row = mapRow(updated.rows[0]);
        await client.query('DELETE FROM "SolarForecastCache" WHERE site_id = $1', [siteId]);
      }
      await client.query('COMMIT');
      return { row, applied: { location: applyLocation, manualLayout: applyManual, result: applyResult } };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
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
