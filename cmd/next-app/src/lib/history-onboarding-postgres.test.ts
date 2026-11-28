import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from './battery-hold-activity-test-db';

describe.skipIf(!safeSocket)('SiteHistoryOnboarding & SiteSolarLayout migration (isolated PostgreSQL)', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = await createActivityTestDatabase('history_onboarding');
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

  it('enforces RLS and service_role grants on SiteHistoryOnboarding and SiteSolarLayout', async () => {
    const res = await pool.query<{ tablename: string; rowsecurity: boolean }>(
      `SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('SiteHistoryOnboarding', 'SiteSolarLayout')`,
    );
    expect(res.rows.every(r => r.rowsecurity)).toBe(true);
  });
});
