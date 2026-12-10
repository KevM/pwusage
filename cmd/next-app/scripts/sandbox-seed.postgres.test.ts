import { createHash } from 'node:crypto';
import { Client, Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedSandbox } from './sandbox-seed';

const socket = process.env.DEV_COPY_TEST_SOCKET;
const safeSocket = socket && /^\/(?:private\/)?tmp\/dev-copy-pg-[a-zA-Z0-9]+$/.test(socket);
if (socket && !safeSocket) throw new Error('Sandbox seed tests require a disposable private local socket');
const PORT = 55442;

// The shapes the copy depends on: a Site owned by a User, a nested tariff chain with
// serial ids, rows naming a user, and a day record whose payload lives in R2.
const SCHEMA = `
CREATE TABLE "User" (id text PRIMARY KEY, refresh_token text);
CREATE TABLE "Site" (id text PRIMARY KEY, user_id text REFERENCES "User", name text, timezone text, live_status_cache text);
CREATE TABLE "SiteMember" (site_id text, user_id text REFERENCES "User");
CREATE TABLE "Tariff" (id serial PRIMARY KEY, site_id text REFERENCES "Site", name text, rate numeric,
    created_by_user_id text REFERENCES "User");
CREATE TABLE "TariffSeason" (id serial PRIMARY KEY, tariff_id integer REFERENCES "Tariff");
CREATE TABLE "TariffSchedule" (id serial PRIMARY KEY, season_id integer REFERENCES "TariffSeason");
CREATE TABLE "DayAttribution" (id bigint PRIMARY KEY, attribution jsonb);
CREATE TABLE "EnergyDayArchive" (site_id text REFERENCES "Site", day_start timestamptz, attribution_id bigint,
    payload bytea, payload_checksum_bin bytea, archive_bucket text, archive_object text,
    archive_offset integer, archive_length integer, PRIMARY KEY (site_id, day_start));
`;

const OBJECT = Buffer.from('xxFIRSTSECONDyy');
const sha = (text: string) => createHash('sha256').update(text).digest();

describe.skipIf(!safeSocket)('sandbox seed', () => {
    let admin: Client;
    let source: Pool;
    let target: Pool;
    const connect = (database: string) => new Pool({ host: socket, port: PORT, database, max: 2 });
    const run = (options: { replace?: boolean; readObject?: () => Promise<Buffer> } = {}) => seedSandbox({
        source, target, replace: options.replace, readObject: options.readObject ?? (async () => OBJECT),
    });

    beforeAll(async () => {
        admin = new Client({ host: socket, port: PORT, database: 'postgres' });
        await admin.connect();
    });
    afterAll(async () => { await admin.end(); });

    beforeEach(async () => {
        for (const name of ['seed_source', 'seed_target']) {
            await admin.query(`DROP DATABASE IF EXISTS ${name}`);
            await admin.query(`CREATE DATABASE ${name}`);
        }
        source = connect('seed_source');
        target = connect('seed_target');
        await source.query(SCHEMA);
        await target.query(SCHEMA);
        await source.query(`ALTER TABLE "Site" ADD COLUMN only_on_dev text DEFAULT 'unmerged';
            CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment (name text PRIMARY KEY);
            INSERT INTO pwusage_env.environment VALUES ('dev')`);
        await source.query(`
            INSERT INTO "User" VALUES ('me', NULL), ('someone', NULL);
            INSERT INTO "Site" VALUES ('s1', 'me', 'Home', 'America/Chicago', 'dev-cache', 'x'),
                ('s2', 'someone', 'Theirs', 'UTC', NULL, 'x');
            INSERT INTO "Tariff" VALUES (40, 's1', 'Mine', 0.1234567890123456789, 'someone'), (41, 's2', 'Theirs', 1, 'someone');
            INSERT INTO "TariffSeason" VALUES (50, 40), (51, 41);
            INSERT INTO "TariffSchedule" VALUES (60, 50), (61, 51);
            INSERT INTO "DayAttribution" VALUES (7, '{"a":1}'), (8, '{"b":2}');`);
        const day = `INSERT INTO "EnergyDayArchive" VALUES ($1, $2, $3, NULL, $4, 'dev-bucket', 'obj', $5, $6)`;
        await source.query(day, ['s1', '2026-01-01', 7, sha('FIRST'), 2, 5]);
        await source.query(day, ['s1', '2026-01-02', 7, sha('SECOND'), 7, 6]);
        await source.query(day, ['s2', '2026-01-01', 8, sha('FIRST'), 2, 5]);
        // What signing in to an empty sandbox leaves behind.
        await target.query(`INSERT INTO "User" VALUES ('me', 'sandbox-grant');
            INSERT INTO "Site" VALUES ('s1', 'me', 'Home', 'UTC', 'sandbox-cache');
            INSERT INTO "SiteMember" VALUES ('s1', 'me');
            INSERT INTO "Tariff" VALUES (40, 's1', 'From Tesla', 9, 'me');`);
    });

    afterEach(async () => { await source.end(); await target.end(); });

    const rows = async (sql: string) => (await target.query(sql)).rows;

    it('copies only the sandbox sites, keeping the sandbox sign-in', async () => {
        await run();

        expect(await rows('SELECT id, user_id, name, timezone, live_status_cache FROM "Site"')).toEqual(
            [{ id: 's1', user_id: 'me', name: 'Home', timezone: 'America/Chicago', live_status_cache: 'sandbox-cache' }]);
        expect(await rows('SELECT * FROM "User"')).toEqual([{ id: 'me', refresh_token: 'sandbox-grant' }]);
        expect(await rows('SELECT name, rate, created_by_user_id FROM "Tariff"')).toEqual(
            [{ name: 'Mine', rate: '0.1234567890123456789', created_by_user_id: 'me' }]);
        expect(await rows('SELECT id FROM "TariffSchedule"')).toEqual([{ id: 60 }]);
        expect(await rows('SELECT id FROM "DayAttribution"')).toEqual([{ id: '7' }]);
        // Serial ids continue after the copied ones.
        expect(await rows(`INSERT INTO "Tariff" (site_id) VALUES ('s1') RETURNING id`)).toEqual([{ id: 41 }]);
    });

    it('stores archived history in the sandbox database', async () => {
        await run();

        expect(await rows(`SELECT convert_from(payload, 'UTF8') AS payload, archive_object, archive_offset
            FROM "EnergyDayArchive" ORDER BY day_start`)).toEqual([
            { payload: 'FIRST', archive_object: null, archive_offset: null },
            { payload: 'SECOND', archive_object: null, archive_offset: null },
        ]);
    });

    it('changes nothing when an archived day does not match its checksum', async () => {
        await expect(run({ readObject: async () => Buffer.alloc(OBJECT.length) })).rejects.toThrow(/checksum/i);

        expect(await rows('SELECT name FROM "Tariff"')).toEqual([{ name: 'From Tesla' }]);
        expect(await rows('SELECT * FROM "EnergyDayArchive"')).toEqual([]);
    });

    it('refuses to replace an earlier copy unless asked', async () => {
        await run();
        await target.query(`UPDATE "Tariff" SET name = 'Edited in sandbox' WHERE id = 40`);

        await expect(run()).rejects.toThrow(/--replace/);
        expect(await rows('SELECT name FROM "Tariff"')).toEqual([{ name: 'Edited in sandbox' }]);

        await run({ replace: true });
        expect(await rows('SELECT name FROM "Tariff"')).toEqual([{ name: 'Mine' }]);
    });

    it('refuses a source that is not the Dev database', async () => {
        await source.query('DELETE FROM pwusage_env.environment');

        await expect(run()).rejects.toThrow(/not the Dev database/);
        expect(await rows('SELECT name FROM "Tariff"')).toEqual([{ name: 'From Tesla' }]);
    });

    it('reports site tables it does not know how to treat', async () => {
        await target.query('CREATE TABLE "BrandNewSetup" (site_id text)');

        expect((await run()).unknownTables).toEqual(['BrandNewSetup']);
    });
});
