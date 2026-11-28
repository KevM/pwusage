import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from './battery-hold-activity-test-db';
import { SolarForecastRepo } from './solar-forecast-repo';

describe.skipIf(!safeSocket)('SolarForecastCache, SolarForecastHistory & OpenMeteoRequestLedger (isolated PostgreSQL)', () => {
  let pool: Pool;
  let repo: SolarForecastRepo;

  beforeAll(async () => {
    pool = await createActivityTestDatabase('solar_forecast');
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

    const onboardingMigration = (await readdir('db-migrations')).find(file =>
      file.endsWith('_site_history_onboarding_and_solar_layout.sql'),
    );
    if (!onboardingMigration) throw new Error('site_history_onboarding_and_solar_layout migration missing');
    await pool.query(await readFile(`db-migrations/${onboardingMigration}`, 'utf8'));

    const forecastMigration = (await readdir('db-migrations')).find(file =>
      file.endsWith('_add_solar_forecast_cache_and_history.sql'),
    );
    if (!forecastMigration) throw new Error('add_solar_forecast_cache_and_history migration missing');
    const sql = await readFile(`db-migrations/${forecastMigration}`, 'utf8');
    await pool.query(sql);
    await pool.query(sql); // idempotent

    const gateMigration = (await readdir('db-migrations')).find(file =>
      file.endsWith('_gate_solar_forecasts_on_consumer_activity.sql'),
    );
    if (!gateMigration) throw new Error('gate_solar_forecasts_on_consumer_activity migration missing');
    const gateSql = await readFile(`db-migrations/${gateMigration}`, 'utf8');
    await pool.query(gateSql);
    await pool.query(gateSql); // idempotent

    const leaseMigration = (await readdir('db-migrations')).find(file =>
      file.endsWith('_add_solar_forecast_refresh_lease.sql'),
    );
    if (!leaseMigration) throw new Error('add_solar_forecast_refresh_lease migration missing');
    const leaseSql = await readFile(`db-migrations/${leaseMigration}`, 'utf8');
    await pool.query(leaseSql);
    await pool.query(leaseSql); // idempotent

    repo = new SolarForecastRepo(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE "SolarForecastCache", "SolarForecastRefreshLease", "SolarForecastHistory", "SiteSolarLayout", net.calls');
    await pool.query(
      `INSERT INTO "User" (id, is_active, refresh_token, auth_status, tesla_refresh_state)
       VALUES ('u1', true, 'rt-1', 'active', 'ready')
       ON CONFLICT (id) DO UPDATE SET is_active = true`,
    );
    await pool.query(
      `INSERT INTO "Site" (id, user_id, tesla_connection_user_id)
       VALUES ('s1', 'u1', 'u1')
       ON CONFLICT (id) DO NOTHING`,
    );
    await pool.query(
      `UPDATE "OpenMeteoRequestLedger" SET deferred_until = NULL, request_timestamps = '{}'::timestamptz[] WHERE id = 1`,
    );
  });

  it('enforces RLS on all 3 new tables', async () => {
    const res = await pool.query<{ tablename: string; rowsecurity: boolean }>(
      `SELECT tablename, rowsecurity
       FROM pg_tables
       WHERE schemaname = 'public'
         AND tablename IN ('SolarForecastCache', 'SolarForecastHistory', 'OpenMeteoRequestLedger')`,
    );
    expect(res.rows).toHaveLength(3);
    expect(res.rows.every(r => r.rowsecurity)).toBe(true);
  });

  it('grants one first-forecast refresh lease across instances when no cache row exists', async () => {
    const now = new Date('2026-11-28T20:00:00Z');
    const [a, b] = await Promise.all([
      repo.acquireRefreshLease('s1', 'instance-a', 30, now),
      repo.acquireRefreshLease('s1', 'instance-b', 30, now),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const winner = a ? 'instance-a' : 'instance-b';
    const loser = a ? 'instance-b' : 'instance-a';

    // The owner may renew; others wait until it is released or expires.
    expect(await repo.acquireRefreshLease('s1', winner, 30, now)).toBe(true);
    expect(await repo.acquireRefreshLease('s1', loser, 30, new Date(now.getTime() + 10_000))).toBe(false);
    expect(await repo.acquireRefreshLease('s1', loser, 30, new Date(now.getTime() + 31_000))).toBe(true);

    await repo.releaseRefreshLease('s1', loser);
    expect(await repo.acquireRefreshLease('s1', winner, 30, new Date(now.getTime() + 32_000))).toBe(true);
  });

  it('enforces RLS on the first-forecast lease table', async () => {
    const res = await pool.query<{ rowsecurity: boolean }>(
      `SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'SolarForecastRefreshLease'`,
    );
    expect(res.rows).toEqual([{ rowsecurity: true }]);
  });

  it('enforces OpenMeteoRequestLedger atomic hourly cap and monotonic GREATEST deferral', async () => {
    const t0 = new Date('2026-11-28T12:00:00Z');
    expect(await repo.reserveOpenMeteoSlot(t0, 2)).toEqual({ granted: true });
    expect(await repo.reserveOpenMeteoSlot(new Date('2026-11-28T12:10:00Z'), 2)).toEqual({ granted: true });
    expect(await repo.reserveOpenMeteoSlot(new Date('2026-11-28T12:20:00Z'), 2)).toEqual({
      granted: false,
      reason: 'exhausted',
    });

    // After 1 hour window slides past t0, another slot is available
    expect(await repo.reserveOpenMeteoSlot(new Date('2026-11-28T13:00:01Z'), 2)).toEqual({ granted: true });

    // Monotonic GREATEST deferral
    await repo.recordOpenMeteoDeferral(new Date('2026-11-28T15:00:00Z'));
    await repo.recordOpenMeteoDeferral(new Date('2026-11-28T14:00:00Z'));
    const ledger = await repo.reserveOpenMeteoSlot(new Date('2026-11-28T13:30:00Z'), 10);
    expect(ledger).toEqual({
      granted: false,
      reason: 'deferred',
      deferredUntil: new Date('2026-11-28T15:00:00Z'),
    });
  });

  it('keeps reservations newer than a caller\'s captured time, so out-of-order callers cannot exceed the budget', async () => {
    // Caller B captured 12:00:00 but reaches the lock after caller A reserved at 12:00:01.
    expect(await repo.reserveOpenMeteoSlot(new Date('2026-11-28T12:00:01Z'), 1)).toEqual({ granted: true });
    expect(await repo.reserveOpenMeteoSlot(new Date('2026-11-28T12:00:00Z'), 1)).toEqual({
      granted: false,
      reason: 'exhausted',
    });
    const ledger = await pool.query<{ request_timestamps: Date[] }>(
      'SELECT request_timestamps FROM "OpenMeteoRequestLedger" WHERE id = 1',
    );
    expect(ledger.rows[0].request_timestamps.map(ts => ts.toISOString())).toEqual(['2026-11-28T12:00:01.000Z']);
  });

  it('enforces SolarForecastHistory cohort upsert rules, elapsed-hour protection, and fingerprint isolation', async () => {
    // Fetched at 2026-11-28T10:30:00Z in UTC
    const fetch1 = Date.parse('2026-11-28T10:30:00Z') / 1000;
    const h09 = Date.parse('2026-11-28T09:00:00Z') / 1000; // elapsed before fetch1 -> NOT same_day
    const h10 = Date.parse('2026-11-28T10:00:00Z') / 1000; // started before fetch1 -> NOT same_day
    const h11 = Date.parse('2026-11-28T11:00:00Z') / 1000; // future at fetch1 -> YES same_day
    const hNext = Date.parse('2026-11-29T12:00:00Z') / 1000; // tomorrow -> YES day_ahead

    await repo.upsertHistoryCohorts('s1', 'fp-a', fetch1, 'UTC', [
      { hourStartSec: h09, energyWh: 100 },
      { hourStartSec: h10, energyWh: 200 },
      { hourStartSec: h11, energyWh: 300 },
      { hourStartSec: hNext, energyWh: 400 },
    ]);

    // Older fetch for h11 must NOT overwrite newer fetch1; newer fetch2 for h11 SHOULD overwrite
    const fetchOlder = Date.parse('2026-11-28T10:00:00Z') / 1000;
    await repo.upsertHistoryCohorts('s1', 'fp-a', fetchOlder, 'UTC', [
      { hourStartSec: h11, energyWh: 999 },
    ]);

    const cohortsAfterOlder = await repo.readHistoryCohorts('s1', 'fp-a', '2026-11-28', hNext + 3600);
    expect(cohortsAfterOlder.sameDayPastForecast).toEqual([{ hourStartSec: h11, energyWh: 300 }]);
    expect(cohortsAfterOlder.dayAheadPastForecast).toEqual([{ hourStartSec: hNext, energyWh: 400 }]);

    const fetchNewer = Date.parse('2026-11-28T10:45:00Z') / 1000;
    await repo.upsertHistoryCohorts('s1', 'fp-a', fetchNewer, 'UTC', [
      { hourStartSec: h11, energyWh: 350 },
    ]);

    const cohortsAfterNewer = await repo.readHistoryCohorts('s1', 'fp-a', '2026-11-28', hNext + 3600);
    expect(cohortsAfterNewer.sameDayPastForecast).toEqual([{ hourStartSec: h11, energyWh: 350 }]);

    // Different fingerprint is isolated
    const otherFp = await repo.readHistoryCohorts('s1', 'fp-b', '2026-11-28', hNext + 3600);
    expect(otherFp.sameDayPastForecast).toEqual([]);
    expect(otherFp.dayAheadPastForecast).toEqual([]);
  });

  it('gates pg_cron trigger on valid layout + missing/stale cache + no deferral, and prunes 15d history without touching cache', async () => {
    const triggerJob = (
      await pool.query<{ schedule: string; command: string }>(
        `SELECT schedule, command FROM cron.job WHERE jobname = 'solar-forecasts-trigger'`,
      )
    ).rows[0];
    expect(triggerJob.schedule).toBe('8,38 * * * *');

    // No SiteSolarLayout -> 0 HTTP calls
    await pool.query(triggerJob.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows).toEqual([]);

    // Valid detected layout with NO consumer demand yet -> 0 HTTP calls (e.g. TRMNL/iOS-only)
    await pool.query(
      `INSERT INTO "SiteSolarLayout" (site_id, latitude, longitude, location_source, location_set_at, status, result)
       VALUES ('s1', 30.27, -97.74, 'map', now(), 'detected', $1::jsonb)`,
      [JSON.stringify({ status: 'detected', confidence: 'high', planes: [{ azimuth: 180, tilt: 20, dcKwp: 6.4 }] })],
    );
    await pool.query(triggerJob.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows).toEqual([]);
    expect(await repo.listDueSiteIds()).toEqual([]);

    // Stale consumer demand (>7d ago) -> still 0 HTTP calls
    await pool.query(
      `UPDATE "SiteSolarLayout" SET last_forecast_requested_at = now() - interval '8 days' WHERE site_id = 's1'`,
    );
    await pool.query(triggerJob.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows).toEqual([]);
    expect(await repo.listDueSiteIds()).toEqual([]);

    // Recent consumer demand stamped via touchForecastDemand -> triggers HTTP call
    await repo.touchForecastDemand('s1');
    expect(await repo.listDueSiteIds()).toEqual(['s1']);
    await pool.query(triggerJob.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows.map(r => r.url)).toEqual([
      'https://example.test/api/cron/solar-forecasts',
    ]);

    // Deferred ledger -> 0 HTTP calls
    await pool.query('TRUNCATE net.calls');
    await repo.recordOpenMeteoDeferral(new Date(Date.now() + 600_000));
    await pool.query(triggerJob.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows).toEqual([]);

    // Clear deferral, insert cache fetched 4h ago (<6h background threshold) covering >24h -> 0 HTTP calls
    await pool.query(`UPDATE "OpenMeteoRequestLedger" SET deferred_until = NULL WHERE id = 1`);
    await repo.upsertCache({
      siteId: 's1',
      fingerprint: 'fp-a',
      cacheRevision: 'fp-a@1',
      fetchedAt: new Date(Date.now() - 4 * 3_600_000),
      coverageStart: new Date(Date.now() - 5 * 3_600_000),
      coverageEnd: new Date(Date.now() + 48 * 3_600_000),
      acClipKw: 5,
      rawIntervals: [{ periodStart: 1000, periodEnd: 4600, powerKw: 2 }],
      correctedIntervals: [{ periodStart: 1000, periodEnd: 4600, powerKw: 1.8 }],
      correctionSummary: {},
      correctedAt: new Date(Date.now() - 4 * 3_600_000),
      actualsThrough: null,
    });
    await pool.query(triggerJob.command);
    expect((await pool.query('SELECT url FROM net.calls')).rows).toEqual([]);
    expect(await repo.listDueSiteIds()).toEqual([]);

    // Nightly 15-day prune removes old history rows and leaves SolarForecastCache intact
    const pruneJob = (
      await pool.query<{ schedule: string; command: string }>(
        `SELECT schedule, command FROM cron.job WHERE jobname = 'solar-forecast-history-prune'`,
      )
    ).rows[0];
    expect(pruneJob.schedule).toBe('47 3 * * *');
    await pool.query(
      `INSERT INTO "SolarForecastHistory" (site_id, fingerprint, cohort, local_day, hours)
       VALUES
         ('s1', 'fp-a', 'same_day', (now() AT TIME ZONE 'UTC')::date - 20, '{"100":{"wh":50,"fetchedAt":90}}'::jsonb),
         ('s1', 'fp-a', 'same_day', (now() AT TIME ZONE 'UTC')::date - 5, '{"200":{"wh":60,"fetchedAt":190}}'::jsonb)`,
    );
    await pool.query(pruneJob.command);
    const remainingHistory = await pool.query('SELECT local_day FROM "SolarForecastHistory"');
    expect(remainingHistory.rows).toHaveLength(1);
    expect((await pool.query('SELECT site_id FROM "SolarForecastCache"')).rows).toHaveLength(1);

    // ON DELETE CASCADE removes both cache and history when Site is deleted
    await pool.query(`DELETE FROM "Site" WHERE id = 's1'`);
    expect((await pool.query('SELECT site_id FROM "SolarForecastCache"')).rows).toHaveLength(0);
    expect((await pool.query('SELECT site_id FROM "SolarForecastHistory"')).rows).toHaveLength(0);
  });
});
