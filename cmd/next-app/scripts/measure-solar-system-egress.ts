import dotenv from 'dotenv';
import type { PoolClient } from 'pg';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

// Read-only. Measures the database bytes behind GET solar-system (readSolarSystemRows) and one Wasm
// layout detection. Usage:
//   DEV_DATABASE_URL="$DATABASE_URL" EGRESS_SITE_ID=<id> npx tsx scripts/measure-solar-system-egress.ts --site <id>
// DEV_DATABASE_URL may also be an entry in .env. The Dev marker guard runs before any measurement.

dotenv.config({ path: path.resolve(process.cwd(), '.env'), quiet: true });

const ITERATIONS = 20;
const DETECT_RUNS = 5;
const SITES = 90;
const WATCH_SESSION_MINUTES = 10;
const WATCH_INTERVAL_SECONDS = 15;
const FOREGROUND_READS_PER_DAY = 12;
const FALLBACK_COORDS = { latitude: 35, longitude: -90 };

function parseSite(argv: string[]): string | null {
    const index = argv.indexOf('--site');
    return index >= 0 ? (argv[index + 1]?.trim() || null) : null;
}

const devDatabaseUrl = process.env.DEV_DATABASE_URL?.trim();
const guardedSiteId = process.env.EGRESS_SITE_ID?.trim();
const siteId = parseSite(process.argv.slice(2));
if (!devDatabaseUrl) {
    console.error('DEV_DATABASE_URL is required. No database connection was opened.');
    process.exitCode = 1;
} else if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to run when NODE_ENV=production. No database connection was opened.');
    process.exitCode = 1;
} else if (!guardedSiteId || !siteId) {
    console.error('EGRESS_SITE_ID and --site <id> are required. No database connection was opened.');
    process.exitCode = 1;
} else if (siteId !== guardedSiteId) {
    console.error('The requested site must match EGRESS_SITE_ID. No database connection was opened.');
    process.exitCode = 1;
} else {
    process.env.DATABASE_URL = devDatabaseUrl;
    void main(siteId).catch((error: unknown) => {
        console.error(`Measurement failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    });
}

function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function socketBytes(client: PoolClient): number {
    const stream = (client as unknown as { connection: { stream: { bytesRead: number } } }).connection.stream;
    return stream.bytesRead;
}

/** Same check as scripts/assert-dev-database.sql; true only with the positive 'dev' marker row. */
async function devMarkerPresent(client: PoolClient): Promise<boolean> {
    const exists = await client.query<{ present: boolean }>(
        "SELECT to_regclass('pwusage_env.environment') IS NOT NULL AS present",
    );
    if (!exists.rows[0]?.present) return false;
    const marker = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pwusage_env.environment WHERE name = 'dev'",
    );
    return (marker.rows[0]?.n ?? 0) > 0;
}

async function main(id: string): Promise<void> {
    const db = await import('../src/lib/db');
    // One dedicated client carries every query, so its socket bytesRead is the whole read.
    const client = await db.pool.connect();
    try {
        if (!(await devMarkerPresent(client))) {
            console.error('Refusing to measure: the database has no dev marker (pwusage_env.environment = dev).');
            process.exitCode = 2;
            return;
        }
        console.log('Dev marker present.');
        // Route every repo `pool.query` to the dedicated client (the pool proxy forwards assignments).
        const dedicatedQuery = client.query.bind(client) as unknown as typeof db.pool.query;
        db.pool.query = dedicatedQuery;

        const siteRes = await client.query<{
            id: string; timezone: string; user_id: string | null;
        }>('SELECT id, timezone, user_id FROM "Site" WHERE id = $1', [id]);
        const site = siteRes.rows[0];
        if (!site) throw new Error(`Site ${id} was not found in the development database.`);

        const { readSolarSystemRows } = await import('../src/lib/solar-system-body');
        const { SolarLayoutRepo } = await import('../src/lib/solar-layout-repo');
        const { formatSiteDate } = await import('../src/lib/date-utils');
        const { readSolarDaysWithSettledCache } = await import('../src/lib/settled-solar-archive-cache');
        const { detectSolarLayoutWasm } = await import('../src/lib/solar-layout-wasm');

        // Egress
        await readSolarSystemRows(site); // warm-up, not counted
        const perRequest: number[] = [];
        for (let i = 0; i < ITERATIONS; i++) {
            const before = socketBytes(client);
            await readSolarSystemRows(site);
            perRequest.push(socketBytes(client) - before);
        }
        const medianBytes = median(perRequest);
        console.log(`solar-system read: ${ITERATIONS} iterations, bytes per request min ${Math.min(...perRequest)} median ${medianBytes} max ${Math.max(...perRequest)}`);

        const watchReadsPerDay = (WATCH_SESSION_MINUTES * 60) / WATCH_INTERVAL_SECONDS;
        const watchMonthly = medianBytes * watchReadsPerDay * 30 * SITES;
        const foregroundMonthly = medianBytes * FOREGROUND_READS_PER_DAY * 30 * SITES;
        const mb = (bytes: number): string => (bytes / 1_000_000).toFixed(2);
        console.log(`Monthly, ${SITES} sites x 30 days, assuming every site is in the named state:`);
        console.log(`  watch: ${watchReadsPerDay} reads/day -> ${mb(watchMonthly)} MB`);
        console.log(`  foreground: ${FOREGROUND_READS_PER_DAY} reads/day -> ${mb(foregroundMonthly)} MB`);
        console.log(`  total (both, upper bound): ${mb(watchMonthly + foregroundMonthly)} MB`);

        // Detection
        const layout = await new SolarLayoutRepo().getBySiteId(id);
        const coords = layout?.latitude != null && layout.longitude != null
            ? { latitude: layout.latitude, longitude: layout.longitude }
            : FALLBACK_COORDS;
        console.log(`Coordinates: ${layout?.latitude != null ? 'from the stored layout' : 'fallback (no stored location)'}`);
        const now = new Date();
        const endDay = formatSiteDate(now, site.timezone);
        const fromDay = formatSiteDate(new Date(now.getTime() - 365 * 86_400_000), site.timezone);
        const bytesBefore = socketBytes(client);
        const readStart = performance.now();
        const solarDays = await readSolarDaysWithSettledCache({
            siteId: id, timeZone: site.timezone, fromDay, endDay,
        });
        const readMs = performance.now() - readStart;
        const readBytes = socketBytes(client) - bytesBefore;
        const samples = solarDays.flatMap(day => day.samples.map(sample => ({
            timestampSec: Math.floor(sample.timestamp.getTime() / 1000),
            solarWh: sample.solarWh,
        })));
        const dayCount = solarDays.filter(day => day.samples.length > 0).length;
        console.log(`Stored days read: ${dayCount} with samples (${solarDays.length} total), ${samples.length} samples, ${readBytes} bytes, ${readMs.toFixed(0)} ms`);

        const times: number[] = [];
        for (let i = 0; i < DETECT_RUNS; i++) {
            const start = performance.now();
            await detectSolarLayoutWasm({ samples, ...coords, timeZone: site.timezone });
            times.push(performance.now() - start);
        }
        const detectMs = median(times);
        console.log(`Detection (Wasm): median ${detectMs.toFixed(0)} ms over ${DETECT_RUNS} runs [${times.map(t => t.toFixed(0)).join(', ')}]`);
        if (dayCount > 0) {
            console.log(`Scaled linearly to 365 days: ${(detectMs * 365 / dayCount / 1000).toFixed(1)} s detection, ${(readBytes * 365 / dayCount / 1_000_000).toFixed(2)} MB read, ${(readMs * 365 / dayCount / 1000).toFixed(1)} s read`);
        }
    } finally {
        client.release();
        await db.pool.end();
    }
}
