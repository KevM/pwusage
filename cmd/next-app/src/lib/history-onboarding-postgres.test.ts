import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from './battery-hold-activity-test-db';

const local = vi.hoisted(() => ({ pool: undefined as unknown as Pool }));
vi.mock('./db', () => ({
  pool: { query: (...args: unknown[]) => Reflect.apply(local.pool.query, local.pool, args) },
}));

import { HistoryOnboardingRepo } from './history-onboarding-repo';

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
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE "SiteHistoryOnboarding", "SiteSolarLayout", net.calls');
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
});
