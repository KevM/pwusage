import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const socket = process.env.DEV_COPY_TEST_SOCKET;
const safeSocket = socket && /^\/(?:private\/)?tmp\/dev-copy-pg-[a-zA-Z0-9]+$/.test(socket);
if (socket && !safeSocket) throw new Error('Dev copy script tests require a disposable private local socket');
const PORT = 55442;

// The parts of the real schema the dev-only scripts touch.
const SCHEMA = `
CREATE TABLE public."Site" (id text PRIMARY KEY, last_live_refresh_at bigint DEFAULT 0, user_id text);
CREATE TABLE public."Tariff" (id serial PRIMARY KEY);
CREATE TABLE public."TariffSchedule" (id serial PRIMARY KEY);
INSERT INTO public."Tariff" VALUES (1);
INSERT INTO public."TariffSchedule" VALUES (1);
CREATE TABLE public."MobileLoginHandoff" (attempt_id uuid PRIMARY KEY, user_id text NOT NULL);
CREATE TABLE public."TrmnlManageHandoff" (id uuid PRIMARY KEY, device_uuid text NOT NULL, trmnl_token text NOT NULL);
CREATE TABLE public."TrmnlInstallation" (uuid text PRIMARY KEY, access_token text, refresh_token text);
INSERT INTO public."Site" VALUES ('s1');
INSERT INTO public."MobileLoginHandoff" VALUES ('00000000-0000-0000-0000-000000000001', 'u1');
INSERT INTO public."TrmnlManageHandoff" VALUES ('00000000-0000-0000-0000-000000000011', 'dev-1', 'prod-trmnl-jwt');
INSERT INTO public."TrmnlInstallation" VALUES ('t1', 'inbound-token', 'unused-refresh-token');
CREATE TABLE public."User" (id text PRIMARY KEY, email text, access_token text, refresh_token text, auth_status text,
    tesla_refresh_state text, is_refreshing integer, refresh_lock_expires bigint, tesla_refresh_attempt_id text,
    refresh_token_fp text, roles text[]);
INSERT INTO public."User" VALUES ('u1', 'owner@example.com', 'prod-access', 'prod-refresh', 'active', 'in_flight', 1, 99, 'prod-attempt', 'prod-fingerprint');
CREATE TABLE public."BatteryHoldActivity" (id serial PRIMARY KEY, push_token text);
INSERT INTO public."BatteryHoldActivity" (push_token) VALUES ('device-token');
CREATE TABLE public."SiteCalendarSubscription" (id text PRIMARY KEY, site_id text NOT NULL, encrypted_url text NOT NULL);
CREATE TABLE public."SiteCalendarTripForecast" (id serial PRIMARY KEY,
    subscription_id text NOT NULL REFERENCES public."SiteCalendarSubscription"(id) ON DELETE CASCADE);
INSERT INTO public."SiteCalendarSubscription" VALUES ('cal-1', 's1', 'prod-encrypted-ics-url');
INSERT INTO public."SiteCalendarTripForecast" (subscription_id) VALUES ('cal-1');
CREATE TABLE public."EnergyDayArchive" (
    site_id text NOT NULL REFERENCES public."Site"(id) ON DELETE CASCADE,
    day_start timestamptz NOT NULL,
    day_end timestamptz NOT NULL,
    sample_count integer NOT NULL,
    revision text NOT NULL DEFAULT 'r1',
    PRIMARY KEY (site_id, day_start),
    UNIQUE (site_id, day_start, revision)
);
CREATE TABLE public."EnergyDaySummary" (
    site_id text NOT NULL,
    day_start timestamptz NOT NULL,
    revision text NOT NULL,
    tariff_id integer NOT NULL REFERENCES public."Tariff"(id),
    tariff_schedule_id integer REFERENCES public."TariffSchedule"(id),
    FOREIGN KEY (site_id, day_start, revision) REFERENCES public."EnergyDayArchive"(site_id, day_start, revision) ON DELETE CASCADE
);
INSERT INTO public."EnergyDayArchive" (site_id, day_start, day_end, sample_count) VALUES
    ('s1', date_trunc('day', now()) - interval '2 days', date_trunc('day', now()) - interval '1 day', 288);
CREATE TABLE public."ArchiveObjectTombstone" (bucket text NOT NULL, object_key text NOT NULL, delete_now boolean NOT NULL DEFAULT false,
    unreferenced_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (bucket, object_key));
INSERT INTO public."ArchiveObjectTombstone" (bucket, object_key) VALUES ('pwusage-history-prod', 'v1/s1/2025.bin');
`;

const MARK_DEV = `CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment (name text PRIMARY KEY); INSERT INTO pwusage_env.environment VALUES ('dev');`;
const DEV_SCRIPTS = ['scripts/assert-dev-database.sql', 'scripts/sanitize-dev-copy.sql'];

// Each case loads and dumps real data through psql; shared CI runners can exceed
// Vitest's 5s unit-test default even when the database operations succeed.
describe.skipIf(!safeSocket)('dev-only SQL scripts against isolated PostgreSQL', { timeout: 30000 }, () => {
    let admin: Pool;
    let target: Pool | undefined;
    let caseNumber = 0;
    let database = '';

    beforeAll(() => { admin = new Pool({ host: socket, port: PORT, user: process.env.USER, database: 'postgres', max: 2 }); });
    afterAll(async () => { await admin?.end(); });
    beforeEach(async () => {
        caseNumber += 1;
        database = `dev_copy_case_${caseNumber}`;
        await admin.query(`CREATE DATABASE ${database}`);
        target = new Pool({ host: socket, port: PORT, user: process.env.USER, database, max: 2 });
        await target.query(SCHEMA);
    });
    afterEach(async () => { await target?.end(); });

    const targetUrl = () => `postgresql:///${database}?host=${encodeURIComponent(socket!)}&port=${PORT}`;
    const rows = async (sql: string) => (await target!.query(sql)).rows;

    // Deliberately without ON_ERROR_STOP: the guard must fail closed on its own.
    async function psql(...files: string[]) {
        const args = [targetUrl(), '-X', '-q', ...files.flatMap((file) => ['-f', file])];
        try {
            const result = await run('psql', args);
            return { code: 0, out: result.stdout + result.stderr };
        } catch (error) {
            const failed = error as { code: number; stdout: string; stderr: string };
            return { code: failed.code, out: failed.stdout + failed.stderr };
        }
    }

    const snapshot = async () => ({
        energy: await rows(`SELECT count(*)::int AS n FROM public."EnergyDayArchive"`),
        handoffs: await rows(`SELECT count(*)::int AS n FROM public."MobileLoginHandoff"`),
        trmnl: await rows(`SELECT access_token, refresh_token FROM public."TrmnlInstallation"`),
        activities: await rows(`SELECT count(*)::int AS n FROM public."BatteryHoldActivity"`),
        users: await rows(`SELECT access_token, refresh_token FROM public."User"`),
        tombstones: await rows(`SELECT count(*)::int AS n FROM public."ArchiveObjectTombstone"`),
    });

    it.each([
        ['has no marker', ''],
        ['has an empty marker table', 'CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment (name text PRIMARY KEY);'],
        ['is marked as another environment', `CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment (name text PRIMARY KEY); INSERT INTO pwusage_env.environment VALUES ('prod');`],
    ])('every dev-only script refuses a database that %s, and changes nothing', async (_label, marker) => {
        if (marker) await target!.query(marker);
        const before = await snapshot();
        for (const script of DEV_SCRIPTS) {
            const result = await psql(script);
            expect(result.code, script).not.toBe(0);
            expect(result.out, script).toContain('not marked as a dev database');
        }
        expect(await snapshot()).toEqual(before);
    });

    it('stops a following destructive file when the guard refuses', async () => {
        const result = await psql('scripts/assert-dev-database.sql', 'scripts/test-fixtures/drop-public.sql');
        expect(result.code).not.toBe(0);
        expect(await rows(`SELECT count(*)::int AS n FROM public."Site"`)).toEqual([{ n: 1 }]);
    });

    it('lets a marked dev database through the guard', async () => {
        await target!.query(MARK_DEV);
        const result = await psql('scripts/assert-dev-database.sql');
        expect(result.out).toBe('');
        expect(result.code).toBe(0);
    });

    it('sanitizes a marked dev copy, keeping what beta relies on', async () => {
        await target!.query(MARK_DEV);
        const result = await psql('scripts/sanitize-dev-copy.sql');
        expect(result.code, result.out).toBe(0);
        expect(await rows(`SELECT count(*)::int AS n FROM public."MobileLoginHandoff"`)).toEqual([{ n: 0 }]);
        expect(await rows(`SELECT count(*)::int AS n FROM public."TrmnlManageHandoff"`)).toEqual([{ n: 0 }]);
        expect(await rows(`SELECT access_token, refresh_token FROM public."TrmnlInstallation"`))
            .toEqual([{ access_token: 'inbound-token', refresh_token: null }]);
        expect(await rows(`SELECT count(*)::int AS n FROM public."EnergyDayArchive"`)).toEqual([{ n: 1 }]);
        expect(await rows(`SELECT count(*)::int AS n FROM public."BatteryHoldActivity"`)).toEqual([{ n: 0 }]);
        // A prod user's secret calendar URL, and the trips derived from it.
        expect(await rows(`SELECT count(*)::int AS n FROM public."SiteCalendarSubscription"`)).toEqual([{ n: 0 }]);
        expect(await rows(`SELECT count(*)::int AS n FROM public."SiteCalendarTripForecast"`)).toEqual([{ n: 0 }]);
        // Prod's R2 deletion queue: inert on Dev, and nothing there may ever name a prod object for deletion.
        expect(await rows(`SELECT count(*)::int AS n FROM public."ArchiveObjectTombstone"`)).toEqual([{ n: 0 }]);
        // Prod's single-use Tesla grant must never be refreshable from beta.
        expect(await rows(`SELECT email, access_token, refresh_token, auth_status FROM public."User"`))
            .toEqual([{ email: 'owner@example.com', access_token: null, refresh_token: null, auth_status: 'revoked' }]);
        // The refresh-token fingerprint goes with the token it describes.
        expect(await rows(`SELECT refresh_token_fp FROM public."User"`)).toEqual([{ refresh_token_fp: null }]);
        // Once prod has the refresh-state migration it never re-runs on the
        // copy, so the scrub sets the matching state itself.
        expect(await rows(`SELECT tesla_refresh_state, is_refreshing, refresh_lock_expires::int AS lock, tesla_refresh_attempt_id FROM public."User"`))
            .toEqual([{ tesla_refresh_state: 'reconnect_required', is_refreshing: 0, lock: 0, tesla_refresh_attempt_id: null }]);
        // Idempotent.
        expect((await psql('scripts/sanitize-dev-copy.sql')).code).toBe(0);
    });

    it('scrubs Tesla tokens on a copy taken before the refresh-state columns exist', async () => {
        await target!.query(`${MARK_DEV} ALTER TABLE public."User" DROP COLUMN tesla_refresh_state, DROP COLUMN is_refreshing, DROP COLUMN refresh_lock_expires, DROP COLUMN tesla_refresh_attempt_id`);
        const result = await psql('scripts/sanitize-dev-copy.sql');
        expect(result.code, result.out).toBe(0);
        expect(await rows(`SELECT refresh_token, auth_status FROM public."User"`)).toEqual([{ refresh_token: null, auth_status: 'revoked' }]);
    });

    it('sanitizes in the same transaction as the data restore', async () => {
        await target!.query(MARK_DEV);
        const result = await run('psql', [targetUrl(), '-X', '-q', '--single-transaction', '-v', 'ON_ERROR_STOP=1',
            '-c', `INSERT INTO public."MobileLoginHandoff" VALUES ('00000000-0000-0000-0000-000000000002', 'u2')`,
            '-f', 'scripts/sanitize-dev-copy.sql']);
        expect(result.stderr).not.toContain('ERROR');
        expect(await rows(`SELECT count(*)::int AS n FROM public."MobileLoginHandoff"`)).toEqual([{ n: 0 }]);
        expect(await rows(`SELECT count(*)::int AS n FROM public."TrmnlManageHandoff"`)).toEqual([{ n: 0 }]);
    });

    // The admin's own sites are what live checks use, so theirs keep running on Dev.
    it('parks rate estimate checks for every copied site except an admin’s', async () => {
        await target!.query(`${MARK_DEV}
            INSERT INTO public."User" (id, roles) VALUES ('u-admin', ARRAY['admin']), ('u-beta', ARRAY['beta']);
            INSERT INTO public."Site" (id, user_id) VALUES ('s-admin', 'u-admin'), ('s-pending', 'u-beta'), ('s-ready', NULL);
            CREATE TABLE public."SiteUtility" (site_id text PRIMARY KEY REFERENCES public."Site"(id), choice text NOT NULL,
                status text NOT NULL, next_check_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now());
            INSERT INTO public."SiteUtility" (site_id, choice, status, next_check_at) VALUES
                ('s-admin', 'auto', 'pending', NULL), ('s-pending', 'auto', 'running', NULL),
                ('s-ready', 'owner', 'needs_plan', now());`);
        expect((await psql('scripts/sanitize-dev-copy.sql')).code).toBe(0);
        expect(await rows(`SELECT site_id, choice, status, next_check_at = 'infinity' AS parked FROM public."SiteUtility" ORDER BY site_id`)).toEqual([
            { site_id: 's-admin', choice: 'auto', status: 'pending', parked: null },
            { site_id: 's-pending', choice: 'auto', status: 'ready', parked: true },
            { site_id: 's-ready', choice: 'owner', status: 'needs_plan', parked: true },
            { site_id: 's1', choice: 'auto', status: 'ready', parked: true },
        ]);
        expect((await psql('scripts/sanitize-dev-copy.sql')).code).toBe(0);
    });

    it('skips rules for tables that do not exist yet', async () => {
        await target!.query(`${MARK_DEV} DROP TABLE public."MobileLoginHandoff"; DROP TABLE public."TrmnlManageHandoff"; DROP TABLE public."TrmnlInstallation"; DROP TABLE public."BatteryHoldActivity"; DROP TABLE public."SiteCalendarTripForecast"; DROP TABLE public."SiteCalendarSubscription"; DROP TABLE public."User"; DROP TABLE public."EnergyDaySummary"; DROP TABLE public."EnergyDayArchive"; DROP TABLE public."ArchiveObjectTombstone";`);
        expect((await psql('scripts/sanitize-dev-copy.sql')).code).toBe(0);
    });
});
