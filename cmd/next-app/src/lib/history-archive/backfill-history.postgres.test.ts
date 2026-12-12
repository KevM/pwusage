import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createBackfillStore, type BackfillStore } from './backfill-history';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migration = new URL('../../../db-migrations/20261201080355_history_backfill.sql', import.meta.url);

describe.skipIf(!socket)('history backfill store on private local PostgreSQL', { timeout: 60000 }, () => {
  let pool: Pool;
  let admin: Pool;
  let store: BackfillStore;
  const database = `history_backfill_test_${randomUUID().replaceAll('-', '')}`;
  const now = new Date('2026-12-01T18:00:00Z');

  beforeAll(async () => {
    if (!socket || !/^\/(?:private\/)?tmp\/compact-energy-pg-[A-Za-z0-9-]+$/.test(socket)
      || (statSync(socket).mode & 0o777) !== 0o700) throw new Error('Unsafe integration socket');
    admin = new Pool({ host: socket, port: 55439, database: 'postgres', user: process.env.USER });
    await admin.query(`CREATE DATABASE ${database}`);
    pool = new Pool({ host: socket, port: 55439, database, user: process.env.USER, max: 3 });
    await pool.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        END $$;
      CREATE TABLE "User" (id text PRIMARY KEY, tesla_history_retry_after timestamptz,
        is_active boolean DEFAULT true, refresh_token text DEFAULT 'token', auth_status text DEFAULT 'active',
        tesla_refresh_state text DEFAULT 'ready');
      CREATE TABLE "Site" (id text PRIMARY KEY, timezone text, installed timestamptz NOT NULL, user_id text,
        history_backfill_from timestamptz);
      CREATE TABLE "Tariff" (id int PRIMARY KEY, site_id text, is_current boolean NOT NULL DEFAULT true);
      CREATE TABLE "TariffEffectivePeriod" (id int PRIMARY KEY, site_id text, tariff_id int);
      CREATE TABLE "EnergyDayArchive" (site_id text, day_start timestamptz, day_end timestamptz, status text, payload bytea,
        PRIMARY KEY (site_id, day_start));`);
    // Applied twice: the migration must be idempotent (its cron block is skipped without pg_cron).
    await pool.query(readFileSync(migration, 'utf8'));
    await pool.query(readFileSync(migration, 'utf8'));
    store = createBackfillStore(pool);
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE "SiteHistoryBackfill", "EnergyDayArchive", "Tariff", "TariffEffectivePeriod";
      DELETE FROM "Site"; DELETE FROM "User";
      INSERT INTO "User" (id, tesla_history_retry_after) VALUES ('owner', NULL), ('limited', '2026-12-01T19:00:00Z');
      INSERT INTO "Site" VALUES
        ('ready', 'America/Chicago', '2024-01-10T06:00:00Z', 'owner', NULL),
        ('no-data', 'America/Chicago', '2024-01-10T06:00:00Z', 'owner', NULL),
        ('only-empty', 'America/Chicago', '2024-01-10T06:00:00Z', 'owner', NULL),
        ('no-plan', 'America/Chicago', '2024-01-10T06:00:00Z', 'owner', NULL),
        ('rate-limited', 'America/Chicago', '2024-01-10T06:00:00Z', 'limited', NULL),
        ('no-user', 'America/Chicago', '2024-01-10T06:00:00Z', NULL, NULL),
        ('period-plan', 'America/Chicago', '2024-01-10T06:00:00Z', 'owner', NULL);
      INSERT INTO "Tariff" VALUES (1, 'ready'), (2, 'no-data'), (3, 'only-empty'), (4, 'rate-limited'), (5, 'no-user');
      INSERT INTO "TariffEffectivePeriod" VALUES (1, 'period-plan', 9);
      INSERT INTO "EnergyDayArchive" VALUES
        ('ready', '2026-06-02T05:00:00Z', '2026-06-03T05:00:00Z', 'complete', NULL),
        ('ready', '2026-06-01T05:00:00Z', '2026-06-02T05:00:00Z', 'empty', NULL),
        ('only-empty', '2026-06-01T05:00:00Z', '2026-06-02T05:00:00Z', 'empty', NULL),
        ('no-plan', '2026-06-01T05:00:00Z', '2026-06-02T05:00:00Z', 'complete', NULL),
        ('rate-limited', '2026-06-01T05:00:00Z', '2026-06-02T05:00:00Z', 'complete', NULL),
        ('no-user', '2026-06-01T05:00:00Z', '2026-06-02T05:00:00Z', 'complete', NULL),
        ('period-plan', '2026-06-01T05:00:00Z', '2026-06-02T05:00:00Z', 'gapped', NULL);`);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${database}`);
    await admin?.end();
  });

  it('picks connected sites with samples and a plan, outside their account retry window', async () => {
    const sites = await store.findSites(now, { limit: 10, siteIds: null });
    expect(sites.map(s => s.siteId).sort()).toEqual(['period-plan', 'ready']);
    expect(sites.find(s => s.siteId === 'ready')).toMatchObject({
      timezone: 'America/Chicago', connectionUserId: 'owner', checkedFrom: null, startedFrom: null, failures: 0, revisits: 0,
      backfillFrom: null,
    });
  });

  it('skips sites whose connection account cannot reach Tesla', async () => {
    await pool.query(`INSERT INTO "User" (id, auth_status, tesla_refresh_state, is_active, refresh_token) VALUES
        ('revoked', 'revoked', 'ready', true, 'token'), ('reconnect', 'active', 'reconnect_required', true, 'token'),
        ('uncertain', 'active', 'uncertain', true, 'token'), ('inactive', 'active', 'ready', false, 'token'),
        ('tokenless', 'active', 'ready', true, '');
      INSERT INTO "Site" (id, timezone, installed, user_id)
        SELECT 'site-' || id, 'America/Chicago', '2024-01-10T06:00:00Z', id FROM "User" WHERE id NOT IN ('owner', 'limited');
      INSERT INTO "Tariff" (id, site_id) SELECT 100 + row_number() OVER (), id FROM "Site" WHERE id LIKE 'site-%';
      INSERT INTO "EnergyDayArchive" (site_id, day_start, day_end, status)
        SELECT id, '2026-06-01T05:00:00Z', '2026-06-02T05:00:00Z', 'complete' FROM "Site" WHERE id LIKE 'site-%';`);
    const sites = await store.findSites(now, { limit: 20, siteIds: null });
    expect(sites.map(s => s.siteId).sort()).toEqual(['period-plan', 'ready']);
  });

  it('uses the site connection account when site membership is on', async () => {
    await pool.query(`ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS tesla_connection_user_id text;
      UPDATE "Site" SET tesla_connection_user_id = 'limited' WHERE id = 'ready';
      UPDATE "Site" SET tesla_connection_user_id = 'owner' WHERE id = 'period-plan'`);
    process.env.SITE_MEMBERSHIP_ENABLED = 'true';
    try {
      const sites = await store.findSites(now, { limit: 10, siteIds: null });
      expect(sites.map(s => [s.siteId, s.connectionUserId])).toEqual([['period-plan', 'owner']]);
    } finally {
      delete process.env.SITE_MEMBERSHIP_ENABLED;
      await pool.query('ALTER TABLE "Site" DROP COLUMN tesla_connection_user_id');
    }
  });

  it('honours the site allowlist and the limit', async () => {
    expect((await store.findSites(now, { limit: 10, siteIds: ['ready'] })).map(s => s.siteId)).toEqual(['ready']);
    expect(await store.findSites(now, { limit: 1, siteIds: null })).toHaveLength(1);
  });

  it('saves progress, skips finished or waiting sites and rotates by last run', async () => {
    await store.saveProgress('ready', { checkedFrom: '2026-05-01', startedFrom: '2026-11-17', failures: 1, revisits: 0, nextAttemptAt: null, outcome: 'failed', finished: false, now });
    let sites = await store.findSites(new Date(+now + 1000), { limit: 10, siteIds: null });
    expect(sites.map(s => s.siteId)).toEqual(['period-plan', 'ready']);
    expect(sites[1]).toMatchObject({ checkedFrom: '2026-05-01', failures: 1 });

    await store.saveProgress('ready', { checkedFrom: '2026-04-01', startedFrom: '2026-11-17', failures: 0, revisits: 0, nextAttemptAt: new Date(+now + 3600_000), outcome: 'no-tokens', finished: false, now });
    sites = await store.findSites(new Date(+now + 1000), { limit: 10, siteIds: null });
    expect(sites.map(s => s.siteId)).toEqual(['period-plan']);

    await store.saveProgress('period-plan', { checkedFrom: '2024-01-10', startedFrom: '2026-11-17', failures: 0, revisits: 0, nextAttemptAt: null, outcome: 'finished', finished: true, now });
    // Two hours on: the rate-limited account is due again and has never run, so it goes first.
    expect((await store.findSites(new Date(+now + 7200_000), { limit: 10, siteIds: null })).map(s => [s.siteId, s.checkedFrom])).toEqual([
      ['rate-limited', null], ['ready', '2026-04-01'],
    ]);
    const { rows } = await pool.query(`SELECT finished_at, last_outcome FROM "SiteHistoryBackfill" WHERE site_id = 'period-plan'`);
    expect(rows[0]).toMatchObject({ finished_at: now, last_outcome: 'finished' });
  });

  it('counts the day records in a range and the ones Tesla answered empty', async () => {
    expect(await store.dayCounts('ready', new Date('2026-06-01T05:00:00Z'), new Date('2026-06-03T05:00:00Z')))
      .toEqual({ records: 2, empty: 1 });
    expect(await store.dayCounts('ready', new Date('2026-06-02T05:00:00Z'), new Date('2026-06-03T05:00:00Z')))
      .toEqual({ records: 1, empty: 0 });
    expect(await store.dayCounts('no-data', new Date('2026-01-01T06:00:00Z'), new Date('2026-07-01T05:00:00Z')))
      .toEqual({ records: 0, empty: 0 });
  });

  it('round-trips where the walk started and its revisits', async () => {
    await store.saveProgress('ready', { checkedFrom: '2024-01-10', startedFrom: '2026-11-17', failures: 0, revisits: 1,
      nextAttemptAt: new Date(+now + 1000), outcome: 'revisit', finished: false, now });
    const [ready] = await store.findSites(new Date(+now + 2000), { limit: 10, siteIds: ['ready'] });
    expect(ready).toMatchObject({ checkedFrom: '2024-01-10', startedFrom: '2026-11-17', revisits: 1 });
  });

  it('finds the oldest day with samples, ignoring empty records', async () => {
    expect(await store.oldestDataDay('ready')).toEqual(new Date('2026-06-02T05:00:00Z'));
    expect(await store.oldestDataDay('only-empty')).toBeNull();
  });

  it('only ever moves the history start later', async () => {
    await store.recordHistoryStart('ready', new Date('2024-02-01T06:00:00Z'));
    await store.recordHistoryStart('ready', new Date('2024-01-20T06:00:00Z'));
    const { rows } = await pool.query(`SELECT history_backfill_from FROM "Site" WHERE id = 'ready'`);
    expect(rows[0].history_backfill_from).toEqual(new Date('2024-02-01T06:00:00Z'));
  });

  it('keeps the later of two account retry times', async () => {
    await store.setUserRetryAfter('limited', new Date('2026-12-01T18:30:00Z'));
    await store.setUserRetryAfter('owner', new Date('2026-12-01T18:30:00Z'));
    const { rows } = await pool.query(`SELECT id, tesla_history_retry_after FROM "User" ORDER BY id`);
    expect(rows).toEqual([
      { id: 'limited', tesla_history_retry_after: new Date('2026-12-01T19:00:00Z') },
      { id: 'owner', tesla_history_retry_after: new Date('2026-12-01T18:30:00Z') },
    ]);
  });

  it('counts settled inline days as the archive backlog and reports the database size', async () => {
    await pool.query(`INSERT INTO "EnergyDayArchive" VALUES
      ('ready', '2026-10-01T05:00:00Z', '2026-10-02T05:00:00Z', 'complete', '\\x01'),
      ('ready', '2026-11-28T06:00:00Z', '2026-11-29T06:00:00Z', 'open', '\\x01')`);
    expect(await store.inlineBacklogDays(now)).toBe(1);
    expect(await store.databaseBytes()).toBeGreaterThan(0);
    expect(await store.isDevDatabase()).toBe(false);
    await pool.query(`CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment (name text); INSERT INTO pwusage_env.environment VALUES ('dev')`);
    try {
      expect(await store.isDevDatabase()).toBe(true);
    } finally {
      await pool.query('DROP SCHEMA pwusage_env CASCADE');
    }
  });

  it('deletes progress with its site', async () => {
    await store.saveProgress('ready', { checkedFrom: '2026-05-01', startedFrom: '2026-11-17', failures: 0, revisits: 0, nextAttemptAt: null, outcome: 'advanced', finished: false, now });
    await pool.query(`DELETE FROM "EnergyDayArchive" WHERE site_id = 'ready'; DELETE FROM "Site" WHERE id = 'ready'`);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM "SiteHistoryBackfill"`);
    expect(rows[0].n).toBe(0);
  });
});
