// Pure logic for the weekly pg_stat_statements egress check. Kept free of
// database access so the guard, argument parsing, sorting and report
// formatting are all unit-testable without a connection.

export type PgStatOrder = 'rows' | 'total_time' | 'calls';

export const PG_STAT_ORDERS: readonly PgStatOrder[] = ['rows', 'total_time', 'calls'];

export const DEFAULT_TOP = 10;
export const MAX_TOP = 100;

export interface StatStatementRow {
    query: string;
    calls: number;
    rows: number;
    totalTimeMs: number;
    meanTimeMs: number;
    maxTimeMs: number;
    stddevTimeMs: number;
}

export type StatStatementsArgsResult =
    | { ok: true; top: number; order: PgStatOrder }
    | { ok: false; error: string };

export type StatStatementsEnvResult =
    | { ok: true; devDatabaseUrl: string }
    | { ok: false; error: string };

export interface StatStatementsEnv {
    DEV_DATABASE_URL?: string | undefined;
    NODE_ENV?: string | undefined;
}

/**
 * Guard for the egress check: it must never open a production connection.
 * The dev database URL and a non-production NODE_ENV are required before any
 * connection is attempted; the database-side dev marker is verified separately
 * after the pool is created (see scripts/check-pg-stat-statements.ts).
 */
export function guardStatStatementsEnv(env: StatStatementsEnv): StatStatementsEnvResult {
    const devDatabaseUrl = env.DEV_DATABASE_URL?.trim();
    if (!devDatabaseUrl) {
        return { ok: false, error: 'DEV_DATABASE_URL is required. No database connection was opened.' };
    }
    if (env.NODE_ENV === 'production') {
        return { ok: false, error: 'Refusing to run the egress check when NODE_ENV=production. No database connection was opened.' };
    }
    return { ok: true, devDatabaseUrl };
}

export function parseStatStatementsArgs(args: string[]): StatStatementsArgsResult {
    let top = DEFAULT_TOP;
    let order: PgStatOrder = 'rows';
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--top') {
            const value = args[i + 1]?.trim();
            if (!value || value.startsWith('--')) {
                return { ok: false, error: '--top requires a number between 1 and 100.' };
            }
            const parsed = Number(value);
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_TOP) {
                return { ok: false, error: '--top requires an integer between 1 and 100.' };
            }
            top = parsed;
            i += 1;
        } else if (arg === '--order') {
            const value = args[i + 1]?.trim();
            if (!value || value.startsWith('--')) {
                return { ok: false, error: '--order requires one of: rows, total_time, calls.' };
            }
            if (!PG_STAT_ORDERS.includes(value as PgStatOrder)) {
                return { ok: false, error: '--order must be one of: rows, total_time, calls.' };
            }
            order = value as PgStatOrder;
            i += 1;
        } else {
            return { ok: false, error: `Unknown argument ${arg}.` };
        }
    }
    return { ok: true, top, order };
}

function toNumber(value: unknown): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
}

/** pg returns int8 columns as strings; normalize to numbers for sorting and formatting. */
export function normalizeStatRow(raw: Record<string, unknown>): StatStatementRow {
    return {
        query: typeof raw.query === 'string' ? raw.query : String(raw.query ?? ''),
        calls: toNumber(raw.calls),
        rows: toNumber(raw.rows),
        totalTimeMs: toNumber(raw.total_time),
        meanTimeMs: toNumber(raw.mean_time),
        maxTimeMs: toNumber(raw.max_time),
        stddevTimeMs: toNumber(raw.stddev_time),
    };
}

function orderValue(row: StatStatementRow, order: PgStatOrder): number {
    if (order === 'rows') return row.rows;
    if (order === 'total_time') return row.totalTimeMs;
    return row.calls;
}

export function selectTopQueries(rows: StatStatementRow[], order: PgStatOrder, top: number): StatStatementRow[] {
    return [...rows].sort((a, b) => orderValue(b, order) - orderValue(a, order)).slice(0, top);
}

const MAX_QUERY_CHARS = 120;

function truncateQuery(query: string): string {
    const normalized = query.replace(/\s+/g, ' ').trim();
    if (normalized.length <= MAX_QUERY_CHARS) return normalized;
    return `${normalized.slice(0, MAX_QUERY_CHARS - 1)}…`;
}

function formatNumber(value: number): string {
    return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(1);
}

export function formatStatReport(rows: StatStatementRow[], order: PgStatOrder): string {
    const orderLabel = order === 'total_time' ? 'total time' : order === 'calls' ? 'calls' : 'total rows';
    if (rows.length === 0) {
        return `No statements recorded in pg_stat_statements yet (ordered by ${orderLabel}).`;
    }
    const lines = [
        `Top ${rows.length} queries by ${orderLabel} (pg_stat_statements, dev database only):`,
        '',
        '# | calls | rows | total ms | mean ms | max ms | query',
        '--|------|------|----------|----------|--------|------',
    ];
    rows.forEach((row, index) => {
        lines.push(
            `${index + 1} | ${formatNumber(row.calls)} | ${formatNumber(row.rows)} | ` +
            `${formatNumber(row.totalTimeMs)} | ${formatNumber(row.meanTimeMs)} | ` +
            `${formatNumber(row.maxTimeMs)} | ${truncateQuery(row.query)}`
        );
    });
    return lines.join('\n');
}

/** Whitelisted column for the SQL ORDER BY; never interpolate user input. */
export function orderColumn(order: PgStatOrder): string {
    if (order === 'total_time') return 'total_exec_time';
    if (order === 'calls') return 'calls';
    return 'rows';
}
