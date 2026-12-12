/**
 * Copies the sandbox's own sites from the Dev database into the local sandbox database:
 * setup, tariffs and energy history, with archived days stored inline so the sandbox does
 * not depend on Dev's bucket. Sign in to the sandbox first; the sites it has are the ones
 * copied. The sandbox's User row (and so its Tesla grant) is never touched.
 *
 *   npm run sandbox:seed               # first copy
 *   npm run sandbox:seed -- --replace  # copy again, discarding sandbox changes to those sites
 *
 * DATABASE_URL (the local sandbox) and DEV_DATABASE_URL come from ~/.pwusage-sandbox/env.
 * Archive objects are read with the signed-in `wrangler` CLI.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from 'dotenv';
import { Pool, type PoolClient } from 'pg';
import { resolveDatabaseConnection } from '../src/lib/db-ssl';
import { isDevDatabase } from '../src/lib/history-archive/bucket-guard';

const bySite = 'site_id::text = ANY($1)';
const seasons = `SELECT id FROM "TariffSeason" WHERE tariff_id IN (SELECT id FROM "Tariff" WHERE ${bySite})`;

/** What is copied, parents before children. */
const COPIED: ReadonlyArray<{ table: string; where: string }> = [
    ...['Tariff', 'TariffSelection', 'TariffSelectionOriginal', 'TariffSelectionVerification',
        'TariffEffectivePeriod', 'TariffReferencePeriod', 'TariffUrdbSource', 'SiteUtility', 'SiteSystemCost',
        'SiteSolarLayout', 'SiteHistoryOnboarding', 'SiteHistoryBackfill', 'SiteLoadProfile', 'SiteIgnoredLocation',
        'VehicleSocSnapshot', 'SolarForecastCache', 'SolarForecastHistory', 'SolarAnalysisSnapshot', 'SolarHealthMonth',
        'EnergyDayArchive', 'EnergyDaySummary'].map(table => ({ table, where: bySite })),
    { table: 'TariffSeason', where: `tariff_id IN (SELECT id FROM "Tariff" WHERE ${bySite})` },
    { table: 'TariffSchedule', where: `season_id IN (${seasons})` },
    // Shared by content between days, so rows are only ever added.
    { table: 'DayAttribution', where: `id IN (SELECT attribution_id FROM "EnergyDayArchive" WHERE ${bySite})` },
];

/** Site tables deliberately left behind: access, devices, secrets, live state and job queues. */
const LEFT_BEHIND = new Set(['Site', 'SiteMember', 'TrmnlInstallation', 'BatteryHold', 'OAuthGrantSite',
    'SiteCalendarSubscription', 'SiteCalendarTripForecast', 'SiteDayYearFile', 'SiteTariffReattribution',
    'TeslaTariffSyncAttempt', 'SolarForecastRefreshLease', 'ArchiveHealAttempt']);

/** `Site` columns that describe this database's own connection and locks, not the home. */
const KEPT_SITE_COLUMNS = new Set(['id', 'user_id', 'tesla_connection_user_id', 'import_lock_id',
    'import_lock_expires', 'last_live_claim_at', 'last_live_refresh_at', 'live_status_cache',
    'connection_lost_at', 'connection_restored_at', 'orphaned_at']);

export interface SeedOptions {
    source: Pool;
    target: Pool;
    readObject: (bucket: string, key: string) => Promise<Buffer>;
    replace?: boolean;
}

export interface SeedResult {
    sites: string[];
    rows: Record<string, number>;
    archivedDays: number;
    /** Local tables with a `site_id` that this script neither copies nor knowingly skips. */
    unknownTables: string[];
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

async function columnsOf(db: Pick<PoolClient, 'query'>, table: string): Promise<string[]> {
    const { rows } = await db.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`, [table]);
    return rows.map(row => row.column_name);
}

/** Columns both databases have, so Dev may carry another branch's unmerged migrations. */
async function sharedColumns(source: PoolClient, target: PoolClient, table: string): Promise<string[]> {
    const onSource = new Set(await columnsOf(source, table));
    return (await columnsOf(target, table)).filter(column => onSource.has(column));
}

/** Rows as one JSON string, passed through unparsed so numbers and bytes stay exact. */
async function readRows(source: PoolClient, table: string, columns: string[], where: string,
    sites: string[]): Promise<{ json: string; count: number }> {
    const { rows } = await source.query<{ json: string; count: number }>(
        `SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]')::text AS json, count(*)::int AS count
         FROM (SELECT ${columns.map(quote).join(', ')} FROM ${quote(table)} WHERE ${where}) r`, [sites]);
    return rows[0];
}

async function userColumns(target: PoolClient, table: string): Promise<Set<string>> {
    const { rows } = await target.query<{ name: string }>(
        `SELECT a.attname AS name FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
         WHERE c.contype = 'f' AND c.conrelid = $1::regclass AND c.confrelid = '"User"'::regclass`, [quote(table)]);
    return new Set(rows.map(row => row.name));
}

async function advanceSequences(target: PoolClient, table: string): Promise<void> {
    const { rows } = await target.query<{ column_name: string; sequence: string }>(
        `SELECT column_name, pg_get_serial_sequence($2, column_name) AS sequence FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 AND pg_get_serial_sequence($2, column_name) IS NOT NULL`,
        [table, quote(table)]);
    for (const { column_name, sequence } of rows) {
        await target.query(`SELECT setval($1, max(${quote(column_name)})) FROM ${quote(table)}
            HAVING max(${quote(column_name)}) IS NOT NULL`, [sequence]);
    }
}

async function inlineArchivedDays(target: PoolClient, sites: string[],
    readObject: SeedOptions['readObject']): Promise<number> {
    const { rows: pointers } = await target.query<{ bucket: string; key: string }>(
        `SELECT DISTINCT archive_bucket AS bucket, archive_object AS key FROM "EnergyDayArchive"
         WHERE ${bySite} AND archive_object IS NOT NULL`, [sites]);
    let days = 0;
    for (const { bucket, key } of pointers) {
        const object = await readObject(bucket, key);
        const { rows } = await target.query<{ ctid: string; start: number; length: number; checksum: Buffer }>(
            `SELECT ctid::text, archive_offset AS start, archive_length AS length, payload_checksum_bin AS checksum
             FROM "EnergyDayArchive" WHERE ${bySite} AND archive_object = $2`, [sites, key]);
        // Updating a row moves its ctid, but never to one that is still waiting here.
        for (const row of rows) {
            const payload = object.subarray(row.start, row.start + row.length);
            if (!createHash('sha256').update(payload).digest().equals(row.checksum)) {
                throw new Error(`Checksum mismatch for ${key} at ${row.start}`);
            }
            await target.query(`UPDATE "EnergyDayArchive" SET payload = $1, archive_bucket = NULL,
                archive_object = NULL, archive_offset = NULL, archive_length = NULL WHERE ctid = $2::tid`,
                [payload, row.ctid]);
            days++;
        }
    }
    return days;
}

async function write(source: PoolClient, target: PoolClient, options: SeedOptions): Promise<SeedResult> {
    await target.query('CREATE SCHEMA IF NOT EXISTS pwusage_sandbox');
    await target.query('CREATE TABLE IF NOT EXISTS pwusage_sandbox.seed (seeded_at timestamptz NOT NULL DEFAULT now())');
    const seeded = await target.query('SELECT 1 FROM pwusage_sandbox.seed');
    if (seeded.rowCount && !options.replace) {
        throw new Error('The sandbox already has a copy from Dev. Run again with --replace to discard changes to those sites.');
    }

    const local = await target.query<{ id: string; user_id: string }>('SELECT id::text, user_id::text FROM "Site"');
    if (!local.rows.length) throw new Error('The sandbox has no sites yet. Sign in to it first.');
    const found = await source.query<{ id: string }>('SELECT id::text FROM "Site" WHERE id::text = ANY($1)',
        [local.rows.map(row => row.id)]);
    const sites = found.rows.map(row => row.id);
    if (!sites.length) throw new Error('Dev has none of the sandbox sites.');
    const owner = local.rows.find(row => row.id === sites[0])!.user_id;

    // Triggers and foreign-key checks off: the rows arrive already consistent, from one snapshot.
    await target.query('SET LOCAL session_replication_role = replica');

    const siteColumns = (await sharedColumns(source, target, 'Site')).filter(column => !KEPT_SITE_COLUMNS.has(column));
    if (siteColumns.length) {
        const { json } = await readRows(source, 'Site', ['id', ...siteColumns], 'id::text = ANY($1)', sites);
        await target.query(`UPDATE "Site" t SET ${siteColumns.map(c => `${quote(c)} = s.${quote(c)}`).join(', ')}
            FROM json_populate_recordset(NULL::"Site", $1::json) s WHERE t.id = s.id`, [json]);
    }

    const plan: Array<{ table: string; where: string; columns: string[] }> = [];
    for (const entry of COPIED) {
        const columns = await sharedColumns(source, target, entry.table);
        if (columns.length) plan.push({ ...entry, columns });
    }
    // Children first, so each filter can still reach its parents.
    for (const { table, where } of [...plan].reverse()) {
        if (table !== 'DayAttribution') await target.query(`DELETE FROM ${quote(table)} WHERE ${where}`, [sites]);
    }

    const result: SeedResult = { sites, rows: {}, archivedDays: 0, unknownTables: [] };
    for (const { table, where, columns } of plan) {
        const { json, count } = await readRows(source, table, columns, where, sites);
        const users = await userColumns(target, table);
        // Other people's ids become the sandbox owner's.
        const values = columns.map(c => users.has(c) ? `CASE WHEN ${quote(c)} IS NOT NULL THEN $2 END` : quote(c));
        await target.query(
            `INSERT INTO ${quote(table)} (${columns.map(quote).join(', ')})
             SELECT ${values.join(', ')} FROM json_populate_recordset(NULL::${quote(table)}, $1::json)
             ${table === 'DayAttribution' ? 'ON CONFLICT (id) DO NOTHING' : ''}`,
            values.some(value => value.includes('$2')) ? [json, owner] : [json]);
        await advanceSequences(target, table);
        result.rows[table] = count;
    }

    if (plan.some(entry => entry.table === 'EnergyDayArchive')) {
        result.archivedDays = await inlineArchivedDays(target, sites, options.readObject);
    }
    await target.query('INSERT INTO pwusage_sandbox.seed DEFAULT VALUES');

    const { rows: siteTables } = await target.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name = 'site_id' ORDER BY table_name`);
    const known = new Set(COPIED.map(entry => entry.table));
    result.unknownTables = siteTables.map(row => row.table_name).filter(t => !known.has(t) && !LEFT_BEHIND.has(t));
    return result;
}

export async function seedSandbox(options: SeedOptions): Promise<SeedResult> {
    if (!await isDevDatabase(options.source)) {
        throw new Error('DEV_DATABASE_URL is not the Dev database (no dev marker); refusing to copy from it.');
    }
    const source = await options.source.connect();
    const target = await options.target.connect();
    try {
        await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await target.query('BEGIN');
        const result = await write(source, target, options);
        await target.query('COMMIT');
        return result;
    } catch (error) {
        await target.query('ROLLBACK');
        throw error;
    } finally {
        await source.query('ROLLBACK');
        source.release();
        target.release();
    }
}

async function readWithWrangler(bucket: string, key: string): Promise<Buffer> {
    const directory = await mkdtemp(path.join(tmpdir(), 'sandbox-seed-'));
    try {
        const file = path.join(directory, 'object');
        await promisify(execFile)('wrangler', ['r2', 'object', 'get', `${bucket}/${key}`, '--remote', '--file', file]);
        return await readFile(file);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

async function main(): Promise<void> {
    // The sandbox's shared settings win, as they do under dev.sh.
    config({ path: [path.join(homedir(), '.pwusage-sandbox/env'), '.env.local', '.env'], quiet: true });
    const targetUrl = process.env.DATABASE_URL?.trim() ?? '';
    const sourceUrl = process.env.DEV_DATABASE_URL?.trim() ?? '';
    if (!sourceUrl) throw new Error('Set DEV_DATABASE_URL in ~/.pwusage-sandbox/env.');
    if (!/@(127\.0\.0\.1|localhost)[:/]/.test(targetUrl)) {
        throw new Error('DATABASE_URL must point at the local sandbox database; refusing to write elsewhere.');
    }
    const { connectionString, ssl } = resolveDatabaseConnection(sourceUrl);
    const source = new Pool({ connectionString, ssl, max: 2 });
    const target = new Pool({ connectionString: targetUrl, max: 2 });
    try {
        const result = await seedSandbox({
            source, target, readObject: readWithWrangler, replace: process.argv.includes('--replace'),
        });
        console.log(`Copied ${result.sites.length} site(s) from Dev.`);
        for (const [table, count] of Object.entries(result.rows)) if (count) console.log(`  ${table}: ${count}`);
        console.log(`  archived days stored locally: ${result.archivedDays}`);
        if (result.unknownTables.length) {
            console.warn(`Not copied, add them to scripts/sandbox-seed.ts: ${result.unknownTables.join(', ')}`);
        }
    } finally {
        await source.end();
        await target.end();
    }
}

if (process.argv[1]?.endsWith('sandbox-seed.ts')) {
    main().catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
