// Weekly pg_stat_statements egress signal (read-only).
// Reports the top statements by rows/total time from the dev database and prints a report.
// Refuses to run against production and requires DEV_DATABASE_URL; the database must carry
// the positive dev marker (pwusage_env.environment = 'dev'). Never runs against prod.
//
//   npx tsx scripts/check-pg-stat-statements.ts [--top <n>] [--order rows|total_time|calls]
import dotenv from 'dotenv';
import path from 'node:path';
import {
    formatStatReport,
    guardStatStatementsEnv,
    normalizeStatRow,
    orderColumn,
    parseStatStatementsArgs,
    selectTopQueries,
    type StatStatementsArgsResult,
} from '../src/lib/pg-stat-statements';

dotenv.config({ path: path.resolve(process.cwd(), '.env'), quiet: true });

const args = parseStatStatementsArgs(process.argv.slice(2));
const env = guardStatStatementsEnv(process.env);
if (!env.ok) {
    console.error(env.error);
    process.exitCode = 1;
} else if (!args.ok) {
    console.error('Usage: npx tsx scripts/check-pg-stat-statements.ts [--top <n>] [--order rows|total_time|calls]');
    console.error(`${args.error} No database connection was opened.`);
    process.exitCode = 1;
} else {
    process.env.DATABASE_URL = env.devDatabaseUrl;
    void startCheck(args).catch((error: unknown) => {
        console.error(`Egress check failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    });
}

async function startCheck(args: Extract<StatStatementsArgsResult, { ok: true }>): Promise<void> {
    const { pool } = await import('../src/lib/db');
    try {
        let marker;
        try {
            marker = await pool.query<{ name: string }>('SELECT name FROM pwusage_env.environment');
        } catch {
            throw new Error('Missing dev database marker (pwusage_env.environment = \'dev\'). No statements were read.');
        }
        if (marker.rows.length !== 1 || marker.rows[0].name !== 'dev') {
            throw new Error('Missing dev database marker (pwusage_env.environment = \'dev\'). No statements were read.');
        }

        let rows: Array<Record<string, unknown>>;
        try {
            const result = await pool.query<Record<string, unknown>>(
                `SELECT query, calls, rows, total_exec_time AS total_time, mean_exec_time AS mean_time, max_exec_time AS max_time, stddev_exec_time AS stddev_time FROM pg_stat_statements ORDER BY ${orderColumn(args.order)} DESC LIMIT $1`,
                [args.top]
            );
            rows = result.rows;
        } catch (error) {
            console.error(
                `pg_stat_statements is unavailable in this database: ${error instanceof Error ? error.message : String(error)}\n` +
                'Enable the pg_stat_statements extension on the dev database to get this signal.'
            );
            process.exitCode = 1;
            return;
        }

        const statements = selectTopQueries(rows.map(normalizeStatRow), args.order, args.top);
        console.log(formatStatReport(statements, args.order));
        console.log('\nThis is a dev-database signal, not a production metric; production has no pg_stat_statements guarantee.');
    } finally {
        await pool.end().catch(() => {});
    }
}
