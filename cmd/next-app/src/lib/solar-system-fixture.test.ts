import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SiteHistoryOnboardingRow, StoredHistorySummary } from './history-onboarding-repo';
import type { SiteSolarLayoutRow } from './solar-layout-repo';
import { composeSolarSystemBody } from './solar-system-body';

// The iOS core tests decode these files; this test fails when the server body drifts from them.
// Regenerate with: UPDATE_SOLAR_FIXTURES=1 npx vitest run src/lib/solar-system-fixture.test.ts
const FIXTURE_DIR = path.resolve(
  __dirname,
  '../../../ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures',
);
const NOW = new Date('2026-11-29T12:00:00.000Z');

const onboarding: SiteHistoryOnboardingRow = {
  siteId: '3f2b8c1e-5a47-4d0e-9b6a-1c2d3e4f5a6b',
  status: 'active',
  pauseReason: null,
  finishReason: null,
  checkedUntil: '2026-11-28',
  oldestChecked: '2026-10-29',
  historyStart: '2023-11-28',
  lastAssessedCheckedDays: 30,
  detectedTargets: null,
  sortedCheckedDays: null,
  producingDays: 9,
  clearDays: 4,
  lastOutlook: null,
  daysWithData: 10,
  dayLedgerFirstDay: '2026-11-19',
  dayLedgerTypes: 'cocnccoocc',
  checkpointRanAt: null,
  checkpointAzimuthRange90: null,
  failures: 0,
  nextAttemptAt: new Date('2026-11-29T12:20:00.000Z'),
  waitReason: 'tesla_limited',
  lockId: null,
  lockExpiresAt: null,
  updatedAt: new Date('2026-11-29T11:45:00.000Z'),
  createdAt: new Date('2026-11-28T09:00:00.000Z'),
};

const solarLayout: SiteSolarLayoutRow = {
  siteId: onboarding.siteId,
  latitude: 37.77,
  longitude: -122.42,
  locationSource: 'device',
  locationSetAt: new Date('2026-11-28T09:00:00.000Z'),
  result: {
    status: 'detected',
    confidence: 'medium',
    reasons: ['Two roof planes fit the clear-day curves.'],
    planes: [
      {
        azimuth: 180,
        tilt: 20,
        dcKwp: 4,
        effectiveKw: 3.6,
        azimuthRange90: [165, 195],
        tiltRange90: [15, 28],
      },
      {
        azimuth: 270,
        tilt: 18,
        dcKwp: 2.4,
        effectiveKw: 2.1,
        azimuthRange90: [250, 290],
        tiltRange90: [10, 30],
      },
    ],
    acClipKw: 7.6,
    historyDays: 60,
    clearDays: 12,
    firstDay: '2026-09-30',
    lastDay: '2026-11-28',
  },
  status: 'detected',
  detectedAt: new Date('2026-11-29T11:00:00.000Z'),
  attemptedAt: new Date('2026-11-29T11:00:00.000Z'),
  detectorVersion: 2,
  resultLatitude: 37.77,
  resultLongitude: -122.42,
  resultLocationSource: 'device',
  manualLayout: {
    systems: [
      {
        id: '8d1a6f52-0b3c-4e7d-a9f1-2c4b6d8e0a13',
        label: 'Main',
        installMonth: 7,
        installYear: 2023,
        inverterAcKw: 7.6,
        faces: [
          {
            id: 'c7e5a1b9-4d2f-4863-b0a7-9e1f3c5d7b24',
            panelCount: 10,
            panelWatts: 400,
            azimuthDegrees: 180,
            tiltDegrees: 20,
          },
          { panelCount: 6, panelWatts: 400 },
        ],
      },
    ],
  },
  manualSetAt: new Date('2026-11-28T10:00:00.000Z'),
  revealOwed: true,
  updatedAt: new Date('2026-11-29T11:00:00.000Z'),
};

const storedHistory: StoredHistorySummary = {
  storedDays: 10,
  earliestDay: '2026-11-19',
  latestDay: '2026-11-28',
};

function buildBody() {
  return composeSolarSystemBody(
    { timezone: 'America/Los_Angeles' },
    {
      onboarding,
      solarLayout,
      userRetryAfter: new Date('2026-11-29T12:45:00.000Z'),
      storedHistory,
    },
    NOW,
  );
}

function checkFixture(name: string, value: unknown): void {
  const file = path.join(FIXTURE_DIR, name);
  const json = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env.UPDATE_SOLAR_FIXTURES === '1') {
    mkdirSync(FIXTURE_DIR, { recursive: true });
    writeFileSync(file, json);
    return;
  }
  expect(JSON.parse(JSON.stringify(value))).toEqual(JSON.parse(readFileSync(file, 'utf8')));
}

describe('solar system fixtures shared with iOS', () => {
  it('matches the solar-system body fixture', () => {
    checkFixture('server-solar-system.json', buildBody());
  });

  it('matches the import response fixture', () => {
    checkFixture('server-solar-import.json', {
      ...buildBody(),
      applied: { location: true, manualLayout: false, result: true },
      rejected: { manualLayout: 'Include at most 10 systems.' },
    });
  });
});
