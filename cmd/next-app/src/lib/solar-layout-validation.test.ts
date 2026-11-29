import { describe, expect, it } from 'vitest';
import {
  SolarLayoutValidationError,
  validateDetectedResult,
  validateManualSolarLayout,
  validateSolarSetupUpload,
} from './solar-layout-repo';
import type { DetectedSolarLayoutDTO } from './solar-layout-wasm';

const UUID_A = '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const UUID_B = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

function detectedFixture(overrides: Partial<DetectedSolarLayoutDTO> = {}): DetectedSolarLayoutDTO {
  return {
    status: 'detected',
    confidence: 'high',
    reasons: ['clear-sky fit'],
    planes: [
      {
        azimuth: 180,
        tilt: 20,
        dcKwp: 6.5,
        effectiveKw: 5.2,
        azimuthRange90: [170, 190],
        tiltRange90: [15, 25],
      },
      {
        azimuth: 90,
        tilt: 35,
        dcKwp: 3.1,
        effectiveKw: 2.4,
        azimuthRange90: [80, 100],
        tiltRange90: [30, 40],
      },
    ],
    acClipKw: 7.6,
    historyDays: 120,
    clearDays: 40,
    firstDay: '2026-01-01',
    lastDay: '2026-11-28',
    shortfall: null,
    ...overrides,
  };
}

function withPlane(index: number, patch: Record<string, unknown>): DetectedSolarLayoutDTO {
  const base = detectedFixture();
  const planes = base.planes.map((plane, i) => (i === index ? { ...plane, ...patch } : plane));
  return { ...base, planes };
}

describe('manual layout ids', () => {
  it('keeps a valid UUID id on systems and faces', () => {
    const layout = validateManualSolarLayout({
      systems: [{ id: UUID_A, faces: [{ id: UUID_B, panelCount: 10, panelWatts: 400 }] }],
    });

    expect(layout.systems[0].id).toBe(UUID_A);
    expect(layout.systems[0].faces[0].id).toBe(UUID_B);
  });

  it('lowercases an uppercase UUID id', () => {
    const layout = validateManualSolarLayout({
      systems: [{ id: UUID_A.toUpperCase(), faces: [{ id: UUID_B.toUpperCase(), panelCount: 1, panelWatts: 400 }] }],
    });

    expect(layout.systems[0].id).toBe(UUID_A);
    expect(layout.systems[0].faces[0].id).toBe(UUID_B);
  });

  it('rejects a non-UUID id', () => {
    expect(() =>
      validateManualSolarLayout({
        systems: [{ id: 'system-1', faces: [{ panelCount: 10, panelWatts: 400 }] }],
      }),
    ).toThrow(SolarLayoutValidationError);
  });
});

describe('validateDetectedResult', () => {
  it('accepts a Wasm detect result fixture', () => {
    expect(validateDetectedResult(detectedFixture())).toEqual(detectedFixture());
  });

  it('rejects an unknown status', () => {
    expect(() => validateDetectedResult(detectedFixture({ status: 'unknown' as 'detected' }))).toThrow(
      SolarLayoutValidationError,
    );
  });

  it('rejects more than 3 planes', () => {
    const plane = detectedFixture().planes[0];
    expect(() =>
      validateDetectedResult(detectedFixture({ planes: [plane, plane, plane, plane] })),
    ).toThrow(SolarLayoutValidationError);
  });

  it('rejects zero planes when status is detected', () => {
    expect(() => validateDetectedResult(detectedFixture({ planes: [] }))).toThrow(SolarLayoutValidationError);
  });

  it('rejects an azimuth above 360', () => {
    expect(() => validateDetectedResult(withPlane(0, { azimuth: 400 }))).toThrow(SolarLayoutValidationError);
  });

  it('rejects a negative tilt', () => {
    expect(() => validateDetectedResult(withPlane(0, { tilt: -1 }))).toThrow(SolarLayoutValidationError);
  });

  it('rejects a dcKwp of zero', () => {
    expect(() => validateDetectedResult(withPlane(0, { dcKwp: 0 }))).toThrow(SolarLayoutValidationError);
  });

  it('rejects NaN in azimuthRange90', () => {
    expect(() => validateDetectedResult(withPlane(0, { azimuthRange90: [NaN, 190] }))).toThrow(
      SolarLayoutValidationError,
    );
  });

  it('rejects a range that is not 2 numbers', () => {
    expect(() => validateDetectedResult(withPlane(0, { tiltRange90: [15] }))).toThrow(SolarLayoutValidationError);
  });

  it('rejects negative historyDays', () => {
    expect(() => validateDetectedResult(detectedFixture({ historyDays: -1 }))).toThrow(SolarLayoutValidationError);
  });
});

describe('validateSolarSetupUpload', () => {
  it('accepts an empty upload', () => {
    expect(validateSolarSetupUpload({})).toEqual({});
  });

  it('ignores unknown top-level keys', () => {
    expect(() => validateSolarSetupUpload({ futureField: { anything: true } })).not.toThrow();
  });

  it('rejects a location with source estimated', () => {
    expect(() =>
      validateSolarSetupUpload({ location: { latitude: 51.5, longitude: -0.12, source: 'estimated' } }),
    ).toThrow(SolarLayoutValidationError);
  });

  it('rejects a detectorVersion that is not an integer', () => {
    const result = {
      result: detectedFixture(),
      detectedAt: '2026-11-29T10:00:00.000Z',
      detectorVersion: 2.5,
      resultLatitude: 51.5,
      resultLongitude: -0.12,
      resultLocationSource: 'device',
    };
    expect(() => validateSolarSetupUpload({ result })).toThrow(SolarLayoutValidationError);
  });

  it('rejects an unparseable detectedAt', () => {
    const result = {
      result: detectedFixture(),
      detectedAt: 'not a date',
      detectorVersion: 2,
      resultLatitude: 51.5,
      resultLongitude: -0.12,
      resultLocationSource: 'device',
    };
    expect(() => validateSolarSetupUpload({ result })).toThrow(SolarLayoutValidationError);
  });

  it('rejects a manual layout with 11 systems', () => {
    const systems = Array.from({ length: 11 }, () => ({ faces: [{ panelCount: 1, panelWatts: 400 }] }));
    expect(() => validateSolarSetupUpload({ manualLayout: { systems } })).toThrow(SolarLayoutValidationError);
  });

  it('accepts a full upload and keeps its values', () => {
    const detectedAtIso = '2026-11-29T10:00:00.000Z';
    const upload = validateSolarSetupUpload({
      location: { latitude: 45.523, longitude: -122.676, source: 'device' },
      manualLayout: { systems: [{ id: UUID_A, faces: [{ panelCount: 10, panelWatts: 400 }] }] },
      result: {
        result: detectedFixture(),
        detectedAt: detectedAtIso,
        detectorVersion: 2,
        resultLatitude: 45.517,
        resultLongitude: -122.676,
        resultLocationSource: 'map',
      },
    });

    expect(upload.location).toEqual({ latitude: 45.52, longitude: -122.68, source: 'device' });
    expect(upload.manualLayout?.systems[0].id).toBe(UUID_A);
    expect(upload.result?.detectedAt).toBeInstanceOf(Date);
    expect(upload.result?.detectedAt.getTime()).toBe(Date.parse(detectedAtIso));
    expect(upload.result?.resultLatitude).toBe(45.52);
    expect(upload.result?.resultLongitude).toBe(-122.68);
    expect(upload.result?.resultLocationSource).toBe('map');
  });

  it('accepts a low-confidence result with no planes', () => {
    expect(() => validateDetectedResult(detectedFixture({ status: 'low-confidence', planes: [] }))).not.toThrow();
  });

  it('rejects an invalid shortfall', () => {
    expect(() =>
      validateDetectedResult(detectedFixture({ shortfall: 'bogus' as DetectedSolarLayoutDTO['shortfall'] })),
    ).toThrow(SolarLayoutValidationError);
  });

  it('rejects a negative effectiveKw', () => {
    expect(() => validateDetectedResult(withPlane(0, { effectiveKw: -1 }))).toThrow(SolarLayoutValidationError);
  });

  it('rejects a non-string reasons entry', () => {
    expect(() => validateDetectedResult(detectedFixture({ reasons: [42 as unknown as string] }))).toThrow(
      SolarLayoutValidationError,
    );
  });

  it('rejects a detectedAt that is not a full ISO 8601 date-time', () => {
    const result = {
      result: detectedFixture(),
      detectedAt: '2026',
      detectorVersion: 2,
      resultLatitude: 51.5,
      resultLongitude: -0.12,
      resultLocationSource: 'device',
    };
    expect(() => validateSolarSetupUpload({ result })).toThrow(SolarLayoutValidationError);
  });
});
