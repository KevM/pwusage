import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CURRENT_SOLAR_DETECTOR_VERSION } from './solar-layout-repo';

const DETECTOR_SWIFT = path.resolve(
  process.cwd(),
  '../ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SolarLayout/SolarLayoutDetector.swift',
);

describe('CURRENT_SOLAR_DETECTOR_VERSION', () => {
  it('matches SolarLayoutDetector.version in the Swift source the Wasm is built from', async () => {
    const source = await readFile(DETECTOR_SWIFT, 'utf8');
    const match = source.match(/public static let version = (\d+)/);
    if (!match) throw new Error('SolarLayoutDetector.version not found in Swift source');

    expect(CURRENT_SOLAR_DETECTOR_VERSION).toBe(Number(match[1]));
  });
});
