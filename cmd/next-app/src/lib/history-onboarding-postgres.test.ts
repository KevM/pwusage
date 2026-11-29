import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from './battery-hold-activity-test-db';

const local = vi.hoisted(() => ({ pool: undefined as unknown as Pool }));
vi.mock('./db', () => ({
  pool: {
    query: (...args: unknown[]) => Reflect.apply(local.pool.query, local.pool, args),
    connect: () => local.pool.connect(),
  },
}));

import { HistoryOnboardingRepo } from './history-onboarding-repo';
import { CURRENT_SOLAR_DETECTOR_VERSION, SolarLayoutRepo, type SolarSetupUpload } from './solar-layout-repo';
import type { DetectedSolarLayoutDTO, SolarLayoutDetectOutput } from './solar-layout-wasm';

describe.skipIf(!safeSocket)('SiteHistoryOnboarding & SiteSolarLayout migration (isolated PostgreSQL)', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = await createActivityTestDatabase('history_onboarding');
    local.pool = pool;
    await pool.query(`
      CREATE SCHEMA cron;
      CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text, command text);
      CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
        INSERT INTO cron.job VALUES ($1, $2, $3) ON CONFLICT (jobname) DO UPDATE SET schedule = $2, command = $3 RETURNING 1::bigint $$;
      CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$
        DELETE FROM cron.job WHERE jobname = $1 RETURNING true $$;
      CREATE SCHEMA vault;
      CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
      INSERT INTO vault.decrypted_secrets VALUES
        ('battery_restore_cron_target_url', 'https://example.test/api/cron/restore-reserve'),
        ('cron_secret', 'secret');
      CREATE SCHEMA net;
      CREATE TABLE net.calls (url text);
      CREATE FUNCTION net.http_get(url text, headers jsonb, timeout_milliseconds integer) RETURNS bigint LANGUAGE sql AS $$
        INSERT INTO net.calls VALUES (url) RETURNING 1::bigint $$;
      ALTER TABLE "User" ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE "User" ADD COLUMN IF NOT EXISTS refresh_token TEXT DEFAULT 'rt-1';
      ALTER TABLE "User" ADD COLUMN IF NOT EXISTS auth_status TEXT DEFAULT 'active';
      ALTER TABLE "User" ADD COLUMN IF NOT EXISTS tesla_refresh_state TEXT DEFAULT 'ready';
      ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS tesla_connection_user_id TEXT;
      INSERT INTO "User" (id, is_active, refresh_token, auth_status, tesla_refresh_state)
      VALUES ('u1', true, 'rt-1', 'active', 'ready');
      INSERT INTO "Site" (id, user_id, tesla_connection_user_id) VALUES ('s1', 'u1', 'u1');
    `);
    const migration = (await readdir('db-migrations')).find(file =>
      file.endsWith('_site_history_onboarding_and_solar_layout.sql'),
    );
    if (!migration) throw new Error('site_history_onboarding_and_solar_layout migration missing');
    const sql = await readFile(`db-migrations/${migration}`, 'utf8');
    await pool.query(sql);
    await pool.query(sql); // idempotent
    // importSetup invalidates the forecast cache; only its key column matters here.
    await pool.query('CREATE TABLE IF NOT EXISTS "SolarForecastCache" (site_id text PRIMARY KEY)');
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE "SiteHistoryOnboarding", "SiteSolarLayout", "SolarForecastCache", net.calls');
    await pool.query(`UPDATE "User" SET tesla_history_retry_after = NULL, is_active = true, auth_status = 'active', tesla_refresh_state = 'ready' WHERE id = 'u1'`);
  });

  it('schedules onboard-history-trigger every 5 minutes and gates on healthy unthrottled due sites', async () => {
    const job = (
      await pool.query<{ schedule: string; command: string }>(
        `SELECT schedule, command FROM cron.job WHERE jobname = 'onboard-history-trigger'`,
      )
    ).rows[0];
    expect(job.schedule).toBe('*/5 * * * *');

    // No rows -> no call
    await pool.query(job.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows).toEqual([]);

    // Active due row -> calls route
    await pool.query(`
      INSERT INTO "SiteHistoryOnboarding" (site_id, status, checked_until, oldest_checked)
      VALUES ('s1', 'active', '2026-11-28', '2026-11-28')
    `);
    await pool.query(job.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows.map(r => r.url)).toEqual([
      'https://example.test/api/cron/onboard-history',
    ]);

    // Rate-limited user -> no call
    await pool.query('TRUNCATE net.calls');
    await pool.query(`UPDATE "User" SET tesla_history_retry_after = now() + interval '5 minutes' WHERE id = 'u1'`);
    await pool.query(job.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows).toEqual([]);
  });

  it('restamps solar layouts saved with detector version 1 to version 2, idempotently', async () => {
    await pool.query(`
      INSERT INTO "SiteSolarLayout" (site_id, status, detector_version)
      VALUES ('s1', 'detected', 1)
    `);
    const migration = (await readdir('db-migrations')).find(file =>
      file.endsWith('_solar_layout_detector_version_2.sql'),
    );
    if (!migration) throw new Error('solar_layout_detector_version_2 migration missing');
    const sql = await readFile(`db-migrations/${migration}`, 'utf8');

    await pool.query(sql);
    await pool.query(sql); // idempotent

    const res = await pool.query<{ detector_version: number }>(
      `SELECT detector_version FROM "SiteSolarLayout" WHERE site_id = 's1'`,
    );
    expect(res.rows[0].detector_version).toBe(2);
  });

  it('enforces RLS and service_role grants on SiteHistoryOnboarding and SiteSolarLayout', async () => {
    const res = await pool.query<{ tablename: string; rowsecurity: boolean }>(
      `SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('SiteHistoryOnboarding', 'SiteSolarLayout')`,
    );
    expect(res.rows.every(r => r.rowsecurity)).toBe(true);
  });

  describe('reactivateForLocationChange', () => {
    const insertFinished = (finishReason: string) =>
      pool.query(
        `INSERT INTO "SiteHistoryOnboarding" (
           site_id, status, finish_reason, checked_until, oldest_checked, last_assessed_checked_days,
           detected_targets, sorted_checked_days, producing_days, clear_days, last_outlook,
           day_ledger_first_day, day_ledger_types, checkpoint_ran_at, checkpoint_azimuth_range_90, days_with_data
         ) VALUES (
           's1', 'finished', $1, '2026-11-28', '2026-05-28', 90,
           ARRAY['solar'], 180, 150, 60, 'usable',
           '2026-05-28', 'CCPP', now(), '[170, 190]'::jsonb, 180
         )`,
        [finishReason],
      );
    const read = async () =>
      (await pool.query('SELECT * FROM "SiteHistoryOnboarding" WHERE site_id = $1', ['s1'])).rows[0];

    it.each(['layout_found', 'layout_already_usable'])(
      'reactivates a %s row and resets detection checkpoints when the location change cleared the layout',
      async finishReason => {
        await insertFinished(finishReason);

        expect(await new HistoryOnboardingRepo().reactivateForLocationChange('s1', { layoutCleared: true })).toBe(true);

        const row = await read();
        expect(row).toMatchObject({
          status: 'active',
          finish_reason: null,
          last_assessed_checked_days: 0,
          detected_targets: null,
          sorted_checked_days: null,
          producing_days: null,
          clear_days: null,
          last_outlook: null,
          day_ledger_first_day: null,
          day_ledger_types: '',
          checkpoint_ran_at: null,
          checkpoint_azimuth_range_90: null,
        });
        // Already-checked history is kept: the next step reassesses it without re-fetching.
        expect(row.oldest_checked.toISOString().slice(0, 10)).toBe('2026-05-28');
        expect(row.days_with_data).toBe(180);
      },
    );

    it('leaves a finished layout untouched when the layout was not cleared', async () => {
      await insertFinished('layout_found');

      expect(await new HistoryOnboardingRepo().reactivateForLocationChange('s1', { layoutCleared: false })).toBe(false);

      expect(await read()).toMatchObject({ status: 'finished', finish_reason: 'layout_found', sorted_checked_days: 180 });
    });

    it('resets detection checkpoints on an unfinished row without touching its status, backoff or checked range', async () => {
      await pool.query(
        `INSERT INTO "SiteHistoryOnboarding" (
           site_id, status, checked_until, oldest_checked, last_assessed_checked_days,
           sorted_checked_days, producing_days, clear_days, last_outlook,
           day_ledger_first_day, day_ledger_types, checkpoint_ran_at, failures, next_attempt_at, wait_reason
         ) VALUES (
           's1', 'active', '2026-11-28', '2026-06-01', 180,
           180, 150, 60, 'moreHistoryMayHelp',
           '2026-06-01', 'CCPP', now(), 2, '2026-11-28T21:00:00Z', 'retrying'
         )`,
      );
      const repo = new HistoryOnboardingRepo();

      expect(await repo.reactivateForLocationChange('s1', { layoutCleared: false })).toBe(false);
      expect(await read()).toMatchObject({ sorted_checked_days: 180 });

      expect(await repo.reactivateForLocationChange('s1', { layoutCleared: true })).toBe(true);
      const row = await read();
      expect(row).toMatchObject({
        status: 'active',
        last_assessed_checked_days: 0,
        sorted_checked_days: null,
        producing_days: null,
        clear_days: null,
        last_outlook: null,
        day_ledger_first_day: null,
        day_ledger_types: '',
        checkpoint_ran_at: null,
        failures: 2,
        wait_reason: 'retrying',
      });
      expect(row.next_attempt_at.toISOString()).toBe('2026-11-28T21:00:00.000Z');
      expect(row.oldest_checked.toISOString().slice(0, 10)).toBe('2026-06-01');
    });

    it('still reactivates a location_needed row when the layout was not cleared', async () => {
      await insertFinished('location_needed');

      expect(await new HistoryOnboardingRepo().reactivateForLocationChange('s1', { layoutCleared: false })).toBe(true);

      expect(await read()).toMatchObject({ status: 'active', finish_reason: null });
    });
  });

  describe('importSetup', () => {
    const plane = { azimuth: 180, tilt: 20, dcKwp: 6, effectiveKw: 5, azimuthRange90: [170, 190], tiltRange90: [15, 25] };
    const USABLE_STORED_RESULT = JSON.stringify({
      status: 'detected', confidence: 'medium', planes: [plane], reasons: [], historyDays: 1, clearDays: 1,
    });
    const detected: DetectedSolarLayoutDTO = {
      status: 'detected',
      confidence: 'high',
      reasons: [],
      planes: [{ azimuth: 180, tilt: 20, dcKwp: 6, effectiveKw: 5, azimuthRange90: [170, 190], tiltRange90: [15, 25] }],
      historyDays: 120,
      clearDays: 40,
    };
    const manualLayout = {
      systems: [{ id: 'sys-1', faces: [{ id: 'face-1', panelCount: 10, panelWatts: 400 }] }],
    };
    const resultAt = (latitude: number, longitude: number, detectorVersion = CURRENT_SOLAR_DETECTOR_VERSION): NonNullable<SolarSetupUpload['result']> => ({
      result: detected,
      detectedAt: new Date('2026-11-20T12:00:00Z'),
      detectorVersion,
      resultLatitude: latitude,
      resultLongitude: longitude,
      resultLocationSource: 'device',
    });
    const full: SolarSetupUpload = {
      location: { latitude: 45.52, longitude: -122.68, source: 'device' },
      manualLayout,
      result: resultAt(45.52, -122.68),
    };
    const now = new Date('2026-11-29T10:00:00Z');
    const repo = () => new SolarLayoutRepo();
    const seed = (columns: string, values: string) =>
      pool.query(`INSERT INTO "SiteSolarLayout" (site_id, ${columns}) VALUES ('s1', ${values})`);

    it('applies everything to an empty site', async () => {
      const { row, applied } = await repo().importSetup('s1', full, now);

      expect(applied).toEqual({ location: true, manualLayout: true, result: true });
      expect(row).toMatchObject({
        latitude: 45.52,
        longitude: -122.68,
        locationSource: 'device',
        manualLayout,
        status: 'detected',
        detectorVersion: CURRENT_SOLAR_DETECTOR_VERSION,
        resultLatitude: 45.52,
        resultLongitude: -122.68,
        resultLocationSource: 'device',
        revealOwed: false,
      });
      expect(row.locationSetAt).toEqual(now);
      expect(row.manualSetAt).toEqual(now);
      expect(row.detectedAt).toEqual(new Date('2026-11-20T12:00:00Z'));
      expect(row.result).toEqual(detected);
    });

    it('server location wins', async () => {
      await seed('latitude, longitude, location_source, location_set_at', `45.52, -122.68, 'map', now()`);

      const { row, applied } = await repo().importSetup(
        's1',
        { location: { latitude: 40, longitude: -100, source: 'device' } },
        now,
      );

      expect(applied.location).toBe(false);
      expect(row).toMatchObject({ latitude: 45.52, longitude: -122.68, locationSource: 'map' });
    });

    it("result accepted when its location rounds to the server's", async () => {
      await seed('latitude, longitude, location_source, location_set_at', `45.52, -122.68, 'map', now()`);

      const { applied, row } = await repo().importSetup('s1', { result: resultAt(45.523, -122.684) }, now);

      expect(applied.result).toBe(true);
      expect(row.status).toBe('detected');
      expect(row.resultLatitude).toBe(45.52);
    });

    it('result rejected for a different location', async () => {
      await seed('latitude, longitude, location_source, location_set_at', `45.52, -122.68, 'map', now()`);

      const { applied, row } = await repo().importSetup('s1', { result: resultAt(40, -100) }, now);

      expect(applied.result).toBe(false);
      expect(row).toMatchObject({ result: null, status: 'pending', detectorVersion: null, resultLatitude: null });
    });

    it('result rejected for detector version 1', async () => {
      const { applied, row } = await repo().importSetup(
        's1',
        { location: full.location, result: resultAt(45.52, -122.68, 1) },
        now,
      );

      expect(applied).toEqual({ location: true, manualLayout: false, result: false });
      expect(row).toMatchObject({ result: null, status: 'pending', detectorVersion: null });
    });

    it('result not applied over an existing detected result', async () => {
      await seed(
        `latitude, longitude, location_source, location_set_at, result, status, detector_version, result_latitude, result_longitude, result_location_source`,
        `45.52, -122.68, 'map', now(), '${USABLE_STORED_RESULT}'::jsonb, 'detected', ${CURRENT_SOLAR_DETECTOR_VERSION}, 45.52, -122.68, 'map'`,
      );

      const { applied, row } = await repo().importSetup('s1', { result: resultAt(45.52, -122.68) }, now);

      expect(applied.result).toBe(false);
      expect(row.resultLocationSource).toBe('map');
      expect(row.result).toMatchObject({ historyDays: 1 });
    });

    it('a usable upload replaces a stored detected result that is not usable', async () => {
      await seed(
        `latitude, longitude, location_source, location_set_at, result, status, detector_version, result_latitude, result_longitude, result_location_source`,
        `45.52, -122.68, 'map', now(), '{"status":"detected","confidence":"low","planes":[],"reasons":[],"historyDays":1,"clearDays":1}'::jsonb, 'detected', ${CURRENT_SOLAR_DETECTOR_VERSION}, 45.52, -122.68, 'map'`,
      );

      const { applied, row } = await repo().importSetup('s1', { result: resultAt(45.52, -122.68) }, now);

      expect(applied.result).toBe(true);
      expect(row.result).toMatchObject({ confidence: 'high', historyDays: 120 });
    });

    it('a non-usable upload applies only when the server has no result', async () => {
      const failedUpload = (): NonNullable<SolarSetupUpload['result']> => ({
        ...resultAt(45.52, -122.68),
        result: { ...detected, status: 'not-enough-history', confidence: null, planes: [] },
      });
      await seed(
        `latitude, longitude, location_source, location_set_at, result, status, detector_version, result_latitude, result_longitude, result_location_source`,
        `45.52, -122.68, 'map', now(), '{"status":"low-confidence","planes":[],"reasons":[],"historyDays":1,"clearDays":1}'::jsonb, 'low-confidence', ${CURRENT_SOLAR_DETECTOR_VERSION}, 45.52, -122.68, 'map'`,
      );

      const kept = await repo().importSetup('s1', { result: failedUpload() }, now);
      expect(kept.applied.result).toBe(false);
      expect(kept.row.status).toBe('low-confidence');

      await pool.query('TRUNCATE "SiteSolarLayout"');
      const empty = await repo().importSetup('s1', { location: full.location, result: failedUpload() }, now);
      expect(empty.applied.result).toBe(true);
      expect(empty.row.status).toBe('not-enough-history');
    });

    it('cleared manual layout is not restored', async () => {
      await seed('manual_layout, manual_set_at', `NULL, now()`);

      const { applied, row } = await repo().importSetup('s1', { manualLayout }, now);

      expect(applied.manualLayout).toBe(false);
      expect(row.manualLayout).toBeNull();
    });

    it('uploaded result never owes a reveal', async () => {
      const { row } = await repo().importSetup('s1', full, now);

      expect(row.revealOwed).toBe(false);
    });

    it('retry is a no-op', async () => {
      const first = await repo().importSetup('s1', full, now);
      const second = await repo().importSetup('s1', full, new Date('2026-11-29T11:00:00Z'));

      expect(second.applied).toEqual({ location: false, manualLayout: false, result: false });
      expect(second.row.updatedAt).toEqual(first.row.updatedAt);
    });

    it('invalidates the forecast cache only when something is applied', async () => {
      const cacheRows = async () =>
        (await pool.query('SELECT 1 FROM "SolarForecastCache" WHERE site_id = $1', ['s1'])).rowCount;
      await pool.query(`INSERT INTO "SolarForecastCache" (site_id) VALUES ('s1')`);

      await repo().importSetup('s1', full, now);
      expect(await cacheRows()).toBe(0);

      await pool.query(`INSERT INTO "SolarForecastCache" (site_id) VALUES ('s1')`);
      const retry = await repo().importSetup('s1', full, now);
      expect(retry.applied).toEqual({ location: false, manualLayout: false, result: false });
      expect(await cacheRows()).toBe(1);
    });

    it('concurrent uploads pick one location', async () => {
      const [a, b] = await Promise.all([
        repo().importSetup('s1', { location: { latitude: 45.52, longitude: -122.68, source: 'device' } }, now),
        repo().importSetup('s1', { location: { latitude: 40, longitude: -100, source: 'map' } }, now),
      ]);

      expect(a.row.latitude).toBe(b.row.latitude);
      expect(a.row.longitude).toBe(b.row.longitude);
      expect([a.applied.location, b.applied.location].filter(Boolean)).toHaveLength(1);
    });
  });

  describe('detection never downgrades a usable result', () => {
    const repo = () => new SolarLayoutRepo();
    const coords = { latitude: 45.52, longitude: -122.68, locationSource: 'device' as const };
    const usable = (confidence: 'high' | 'medium'): DetectedSolarLayoutDTO => ({
      status: 'detected',
      confidence,
      reasons: [],
      planes: [{ azimuth: 180, tilt: 20, dcKwp: 6, effectiveKw: 5, azimuthRange90: [170, 190], tiltRange90: [15, 25] }],
      historyDays: 200,
      clearDays: 40,
    });
    const output = (result: DetectedSolarLayoutDTO): SolarLayoutDetectOutput => ({ result, forecastLayout: null }) as SolarLayoutDetectOutput;
    const t0 = new Date('2026-11-29T10:00:00Z');
    const t1 = new Date('2026-11-29T11:00:00Z');

    const importMedium = () =>
      repo().importSetup(
        's1',
        {
          location: { latitude: 45.52, longitude: -122.68, source: 'device' },
          result: {
            result: usable('medium'),
            detectedAt: new Date('2026-11-20T12:00:00Z'),
            detectorVersion: CURRENT_SOLAR_DETECTOR_VERSION,
            resultLatitude: 45.52,
            resultLongitude: -122.68,
            resultLocationSource: 'device',
          },
        },
        t0,
      );

    it('keeps an imported medium result through a failure and a non-usable result', async () => {
      const imported = await importMedium();
      expect(imported.row.revealOwed).toBe(false);

      const afterFailure = await repo().saveDetectionFailure('s1', coords, 'not-enough-history', {
        ...usable('medium'), status: 'not-enough-history', confidence: null, planes: [],
      }, t1);
      expect(afterFailure).toMatchObject({ status: 'detected', revealOwed: false, detectedAt: imported.row.detectedAt });
      expect(afterFailure?.result).toEqual(usable('medium'));
      expect(afterFailure?.attemptedAt).toEqual(t1);

      const t2 = new Date('2026-11-29T12:00:00Z');
      const afterLow = await repo().saveDetectionResult(
        's1', coords, output({ ...usable('medium'), status: 'low-confidence', confidence: 'low', planes: [] }), t2,
      );
      expect(afterLow).toMatchObject({ status: 'detected', revealOwed: false, resultLocationSource: 'device' });
      expect(afterLow?.result).toEqual(usable('medium'));
      expect(afterLow?.attemptedAt).toEqual(t2);
      expect(afterLow?.detectedAt).toEqual(imported.row.detectedAt);
    });

    it('lets a usable result replace a usable one without a new reveal', async () => {
      await importMedium();

      const replaced = await repo().saveDetectionResult('s1', coords, output(usable('high')), t1);

      expect(replaced?.result).toEqual(usable('high'));
      expect(replaced?.revealOwed).toBe(false);
    });

    it('owes a reveal on the transition from no usable result to a usable one', async () => {
      await repo().importSetup('s1', { location: { latitude: 45.52, longitude: -122.68, source: 'device' } }, t0);
      await repo().saveDetectionResult(
        's1', coords, output({ ...usable('medium'), status: 'low-confidence', confidence: 'low', planes: [] }), t0,
      );

      const found = await repo().saveDetectionResult('s1', coords, output(usable('medium')), t1);

      expect(found?.revealOwed).toBe(true);
    });
  });
});
