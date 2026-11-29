import { pool } from '@/lib/db';
import { errorFields, logEvent } from '@/lib/observability';

/**
 * Per-grant request cap shared by every bearer-token integration route (MCP,
 * billing). Counts live in Postgres so all app instances add to the same
 * window; an in-memory counter would reset per instance.
 */
export const GRANT_RATE_LIMIT_MAX = 60;
export const GRANT_RATE_LIMIT_WINDOW_SECONDS = 60;

/** How long to ask callers to back off when the counter can't be read. */
export const GRANT_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS = 5;

export type GrantRateLimitResult =
    | { allowed: true }
    | { allowed: false; reason: 'rate_limited' | 'unavailable'; retryAfterSeconds: number };

/** Postgres `undefined_table`: the deploy went live before its migration ran. */
const UNDEFINED_TABLE = '42P01';

function isUndefinedTable(error: unknown): boolean {
    return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === UNDEFINED_TABLE;
}

interface CounterRow {
    count: number;
    window_start: Date;
}

// One atomic statement: start a new window once the old one has elapsed,
// otherwise count this request in the current one.
const BUMP_COUNTER_SQL = `
INSERT INTO "GrantRateLimit" (grant_id, window_start, count) VALUES ($1, $2, 1)
ON CONFLICT (grant_id) DO UPDATE SET
    window_start = CASE WHEN "GrantRateLimit".window_start <= $2::timestamptz - make_interval(secs => $3)
                        THEN $2 ELSE "GrantRateLimit".window_start END,
    count = CASE WHEN "GrantRateLimit".window_start <= $2::timestamptz - make_interval(secs => $3)
                 THEN 1 ELSE "GrantRateLimit".count + 1 END
RETURNING count, window_start`;

export async function checkGrantRateLimit(grantId: string, now: Date = new Date()): Promise<GrantRateLimitResult> {
    let row: CounterRow | undefined;
    try {
        const result = await pool.query<CounterRow>(BUMP_COUNTER_SQL, [grantId, now, GRANT_RATE_LIMIT_WINDOW_SECONDS]);
        row = result.rows[0];
    } catch (error) {
        logEvent('warn', 'grant_rate_limit.error', { grantId, ...errorFields(error) });
        // A missing table is a deploy/migration ordering gap, not database distress:
        // let traffic through rather than turning it into an outage.
        if (isUndefinedTable(error)) return { allowed: true };
        // Otherwise fail closed. Auth just succeeded on this same database, so an
        // error here usually means it is overloaded or out of connections, and
        // letting the request through would add load exactly when it hurts.
        return { allowed: false, reason: 'unavailable', retryAfterSeconds: GRANT_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS };
    }
    if (!row || row.count <= GRANT_RATE_LIMIT_MAX) return { allowed: true };

    const windowEndMs = new Date(row.window_start).getTime() + GRANT_RATE_LIMIT_WINDOW_SECONDS * 1000;
    return { allowed: false, reason: 'rate_limited', retryAfterSeconds: Math.max(1, Math.ceil((windowEndMs - now.getTime()) / 1000)) };
}

/** HTTP status and JSON error body for a request the limiter refused. */
export function grantRateLimitRejection(result: { reason: 'rate_limited' | 'unavailable' }): { status: number; error: string } {
    return result.reason === 'rate_limited'
        ? { status: 429, error: 'rate_limited' }
        : { status: 503, error: 'temporarily_unavailable' };
}

export function grantRateLimitResponseHeaders(result: { retryAfterSeconds: number }): Record<string, string> {
    return { 'Retry-After': String(result.retryAfterSeconds) };
}
