import { pool } from './db';
import type { SolarAnalysisSnapshot, WeatherSnapshot } from './solar-analysis-contract';
import type { SavingsCycleCache } from './solar-analysis-savings';
import type { SolarHealthYearCache } from './solar-health-wasm';

export async function readSolarAnalysis(siteId: string): Promise<SolarAnalysisSnapshot | null> {
    const { rows } = await pool.query<{ result: SolarAnalysisSnapshot | null }>(
        'SELECT result FROM "SolarAnalysisSnapshot" WHERE site_id = $1', [siteId],
    );
    return rows[0]?.result ?? null;
}

export async function recordSolarAnalysisDemand(siteId: string): Promise<void> {
    await pool.query(`
        INSERT INTO "SolarAnalysisSnapshot" (site_id) VALUES ($1)
        ON CONFLICT (site_id) DO UPDATE SET requested_at = now(),
            next_check_at = CASE WHEN "SolarAnalysisSnapshot".requested_at < now() - interval '7 days'
                THEN now() ELSE "SolarAnalysisSnapshot".next_check_at END
        WHERE "SolarAnalysisSnapshot".requested_at < now() - interval '1 hour'
    `, [siteId]);
}

export interface SolarAnalysisClaim {
    site_id: string;
    lease_until: Date;
    revision: string | null;
    result: SolarAnalysisSnapshot | null;
    weather: WeatherSnapshot | null;
    health_years: SolarHealthYearCache | null;
}

export interface SolarAnalysisUpdate {
    revision?: string | null;
    result?: SolarAnalysisSnapshot | null;
    weather?: WeatherSnapshot | null;
    healthYears?: SolarHealthYearCache | null;
    savingsCycles?: SavingsCycleCache | null;
}

/** The per-cycle Savings cache. Read only when a refresh recomputes, so rechecks don't carry it. */
export async function readSolarAnalysisSavingsCycles(siteId: string): Promise<SavingsCycleCache | null> {
    const { rows } = await pool.query<{ savings_cycles: SavingsCycleCache | null }>(
        'SELECT savings_cycles FROM "SolarAnalysisSnapshot" WHERE site_id = $1', [siteId],
    );
    return rows[0]?.savings_cycles ?? null;
}

export async function claimSolarAnalysis(): Promise<SolarAnalysisClaim | null> {
    const { rows } = await pool.query<SolarAnalysisClaim>(`
        WITH due AS (
            SELECT site_id FROM "SolarAnalysisSnapshot"
            WHERE next_check_at <= now() AND requested_at >= now() - interval '7 days'
              AND (lease_until IS NULL OR lease_until < now())
            ORDER BY next_check_at, site_id LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE "SolarAnalysisSnapshot" s SET lease_until = date_trunc('milliseconds', now()) + interval '90 seconds'
        FROM due WHERE s.site_id = due.site_id
        RETURNING s.site_id, s.lease_until, s.revision, s.result, s.weather, s.health_years
    `);
    return rows[0] ?? null;
}

export async function finishSolarAnalysis(
    claim: SolarAnalysisClaim,
    delaySeconds: number,
    update?: SolarAnalysisUpdate,
): Promise<boolean> {
    const result = await pool.query(`
        UPDATE "SolarAnalysisSnapshot" SET lease_until = NULL, next_check_at = now() + make_interval(secs => $3),
            revision = CASE WHEN $4 THEN $5::text ELSE revision END,
            result = CASE WHEN $6 THEN $7::jsonb ELSE result END,
            weather = CASE WHEN $8 THEN $9::jsonb ELSE weather END,
            health_years = CASE WHEN $10 THEN $11::jsonb ELSE health_years END,
            savings_cycles = CASE WHEN $12 THEN $13::jsonb ELSE savings_cycles END
        WHERE site_id = $1 AND lease_until = $2 AND lease_until > now()
    `, [
        claim.site_id,
        claim.lease_until,
        delaySeconds,
        update?.revision !== undefined,
        update?.revision ?? null,
        update?.result !== undefined,
        update?.result ?? null,
        update?.weather !== undefined,
        update?.weather ?? null,
        update?.healthYears !== undefined,
        update?.healthYears ?? null,
        update?.savingsCycles !== undefined,
        update?.savingsCycles ?? null,
    ]);
    return result.rowCount === 1;
}

export interface SolarHealthMonthInput {
    year: number;
    month: number;
    factor: number;
    clearDays: number;
}

/** The overall result as of the latest completed month, kept on that month's row. */
export interface SolarHealthCheckpointInput {
    year: number;
    month: number;
    scoreVsNew: number | null;
    agingPercentPerYear: number | null;
}

/**
 * Upserts each month's Solar Health factor (`trend.months`, which spans the whole stored history,
 * so the first write fills past months too) and stores the overall score on the latest month's row.
 * Earlier months keep the score recorded when they were the latest.
 */
export async function recordSolarHealthMonths(
    siteId: string, months: SolarHealthMonthInput[], checkpoint: SolarHealthCheckpointInput,
): Promise<void> {
    if (!months.length) return;
    await pool.query(`
        INSERT INTO "SolarHealthMonth" (site_id, month, factor, clear_days, score_vs_new, aging_percent_per_year, updated_at)
        SELECT $1, make_date(m.year, m.month, 1), m.factor, m.clear_days,
            CASE WHEN m.year = $5 AND m.month = $6 THEN $7::float8 END,
            CASE WHEN m.year = $5 AND m.month = $6 THEN $8::float8 END,
            now()
        FROM unnest($2::int[], $3::int[], $4::float8[], $9::int[]) AS m(year, month, factor, clear_days)
        ON CONFLICT (site_id, month) DO UPDATE SET
            factor = EXCLUDED.factor, clear_days = EXCLUDED.clear_days, updated_at = EXCLUDED.updated_at,
            score_vs_new = COALESCE(EXCLUDED.score_vs_new, "SolarHealthMonth".score_vs_new),
            aging_percent_per_year = COALESCE(EXCLUDED.aging_percent_per_year, "SolarHealthMonth".aging_percent_per_year)
    `, [
        siteId, months.map(m => m.year), months.map(m => m.month), months.map(m => m.factor),
        checkpoint.year, checkpoint.month, checkpoint.scoreVsNew, checkpoint.agingPercentPerYear,
        months.map(m => m.clearDays),
    ]);
}

/** Whether a month's row exists: it is written, with its checkpoint score, when it is the latest month. */
export async function hasSolarHealthMonth(siteId: string, year: number, month: number): Promise<boolean> {
    const { rows } = await pool.query(
        'SELECT 1 FROM "SolarHealthMonth" WHERE site_id = $1 AND month = make_date($2, $3, 1)',
        [siteId, year, month],
    );
    return rows.length > 0;
}
