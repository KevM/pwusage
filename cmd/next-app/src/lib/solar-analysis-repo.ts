import { pool } from './db';
import type { SolarAnalysisSnapshot, WeatherSnapshot } from './solar-analysis-contract';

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
        RETURNING s.site_id, s.lease_until, s.revision, s.result, s.weather
    `);
    return rows[0] ?? null;
}

export async function finishSolarAnalysis(
    claim: SolarAnalysisClaim,
    delaySeconds: number,
    update?: { revision: string; result: SolarAnalysisSnapshot; weather: WeatherSnapshot | null },
): Promise<boolean> {
    const result = await pool.query(`
        UPDATE "SolarAnalysisSnapshot" SET lease_until = NULL, next_check_at = now() + make_interval(secs => $3),
            revision = CASE WHEN $4::text IS NULL THEN revision ELSE $4 END,
            result = CASE WHEN $4::text IS NULL THEN result ELSE $5::jsonb END,
            weather = CASE WHEN $4::text IS NULL THEN weather ELSE $6::jsonb END
        WHERE site_id = $1 AND lease_until = $2 AND lease_until > now()
    `, [claim.site_id, claim.lease_until, delaySeconds, update?.revision, update?.result, update?.weather]);
    return result.rowCount === 1;
}
