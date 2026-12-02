import type { PoolClient } from 'pg';
import { pool, Tariff, TariffSchedule } from './db';
import { ParsedTariff, tariffContentHash } from './importer/tariff-parser';
import { logEvent } from './observability';
import { deriveRatePlanEligibility } from './rate-plan-eligibility';
import { SiteRepo } from './site-repo';
import { enqueueReattributionOnClient, logReattributionEnqueued, type EnqueuedReattribution, type EnqueueReattributionParams } from './tariff-reattribution-queue';
import { addCalendarDays, computeSpanMutations, isProtectedSpan, siteLocalDateString } from './tariff-timeline';
import {
  applyEstimatesOnClient,
  applySpanMutationPlan,
  bumpSiteTimelineRevisionOnClient,
  insertTariffGraph,
  insertTariffSelectionOnClient,
  loadExistingSpans,
} from './tariff-timeline-repo';

/** The site-local date of the earliest archived day, or `today` when there is none (or it is later). */
async function firstArchivedDay(client: PoolClient, siteId: string, timeZone: string, today: string): Promise<string> {
  const { rows } = await client.query<{ first_day: string | null }>(
    `SELECT (MIN(day_start) AT TIME ZONE $2)::date::text AS first_day FROM "EnergyDayArchive" WHERE site_id = $1`,
    [siteId, timeZone]
  );
  const first = rows[0]?.first_day ?? null;
  return first !== null && first < today ? first : today;
}

export class TariffRepo {
  // === Queries ===
  // No is_current filter on purpose: returns ALL versions, used by the billing
  // name-resolution map so historical EnergyData rows (which keep an older
  // version's tariff_id) still resolve to a tariff name.
  async getTariffsForSite(siteId: string): Promise<Tariff[]> {
    const res = await pool.query('SELECT id, site_id, name, updated FROM "Tariff" WHERE site_id = $1', [siteId]);
    return res.rows;
  }

  async getSchedulesForSite(siteId: string): Promise<TariffSchedule[]> {
    const res = await pool.query(
      `SELECT ts.*,
              COALESCE(ts.buy_rate, s.buy_rate) AS buy_rate,
              COALESCE(ts.sell_rate, s.sell_rate) AS sell_rate
       FROM "TariffSchedule" ts
       JOIN "TariffSeason" s ON ts.season_id = s.id
       JOIN "Tariff" t ON s.tariff_id = t.id
       WHERE t.site_id = $1`,
      [siteId]
    );
    return res.rows.map(row => ({
      id: Number(row.id),
      season_id: Number(row.season_id),
      name: row.name,
      buy_rate: row.buy_rate === null ? null : Number(row.buy_rate),
      sell_rate: row.sell_rate === null ? null : Number(row.sell_rate),
      from_day_of_week: row.from_day_of_week === null ? null : Number(row.from_day_of_week),
      from_hour: row.from_hour === null ? null : Number(row.from_hour),
      from_minute: row.from_minute === null ? null : Number(row.from_minute),
      to_day_of_week: row.to_day_of_week === null ? null : Number(row.to_day_of_week),
      to_hour: row.to_hour === null ? null : Number(row.to_hour),
      to_minute: row.to_minute === null ? null : Number(row.to_minute),
    }));
  }

  // === Commands ===
  /**
   * Append a new Tesla tariff version (Tariff + seasons + schedules) without
   * deleting prior versions or overwriting active manual effective-date spans.
   * Deduplicates against the latest source = 'tesla' version. Returns whether a version was stored.
   * `requireNoTariff` stores nothing when the site already has a Tesla or manual tariff (checked
   * under the lock); URDB estimates don't count.
   */
  async addTariffVersion(
    siteId: string,
    parsed: ParsedTariff,
    metadata?: { name: string | null; code: string | null },
    options: { requireNoTariff?: boolean } = {}
  ): Promise<boolean> {
    const newHash = tariffContentHash(parsed);
    const client = await pool.connect();
    let changed = false;
    let reattribution: EnqueueReattributionParams | null = null;
    let queued: EnqueuedReattribution | null = null;
    try {
      await client.query('BEGIN');

      // Acquire write lock on the parent Site row to serialize concurrent tariff updates for this site.
      const siteLock = await client.query<{ rate_country?: string | null }>(
        'SELECT rate_country FROM "Site" WHERE id = $1 FOR UPDATE',
        [siteId]
      );
      const isUsEligible = deriveRatePlanEligibility(siteLock.rows[0]?.rate_country ?? null) === 'us';
      const nextUtilityStatus = isUsEligible ? 'pending' : 'ready';

      // A backfill of the plan saved in Site.json is stale once a Tesla or manual tariff exists: a sync may
      // have stored a newer plan since the caller chose this site. Checked under the site lock.
      if (options.requireNoTariff) {
        const existing = await client.query(`SELECT 1 FROM "Tariff" WHERE site_id = $1 AND source <> 'estimated' LIMIT 1`, [siteId]);
        if (existing.rowCount) {
          await client.query('COMMIT');
          return false;
        }
      }

      // Deduplicate against the latest 'tesla' tariff so an active manual plan
      // does not cause repeated Tesla syncs to insert duplicate versions.
      const latestTesla = (await client.query<{ id: number; content_hash: string | null }>(
        `SELECT id, content_hash FROM "Tariff" WHERE site_id = $1 AND source = 'tesla' ORDER BY id DESC LIMIT 1`,
        [siteId]
      )).rows[0];
      if (latestTesla?.content_hash === newHash) {
        let metadataUpdated = false;
        if (metadata) {
          const updated = await client.query(`UPDATE "Tariff" SET plan_name = $2, plan_code = $3 WHERE id = $1 AND (plan_name IS DISTINCT FROM $2 OR plan_code IS DISTINCT FROM $3)`, [latestTesla.id, metadata.name, metadata.code]);
          if (updated.rowCount) {
            metadataUpdated = true;
            if (isUsEligible) {
              await client.query(`INSERT INTO "SiteUtility" (site_id, choice, status) VALUES ($1, 'auto', 'pending') ON CONFLICT (site_id) DO UPDATE SET status = 'pending', updated_at = clock_timestamp()`, [siteId]);
            }
            await bumpSiteTimelineRevisionOnClient(client, siteId);
          }
        }
        await client.query('COMMIT');
        if (metadataUpdated) new SiteRepo().invalidateCache(siteId);
        return false;
      }

      const newTariffId = await insertTariffGraph(client, siteId, parsed, 'tesla', null, false, newHash);
      if (metadata) await client.query('UPDATE "Tariff" SET plan_name = $2, plan_code = $3 WHERE id = $1', [newTariffId, metadata.name, metadata.code]);
      await client.query(
        `INSERT INTO "SiteUtility" (site_id, choice, status, next_check_at)
         VALUES ($1, 'auto', $2, NULL)
         ON CONFLICT (site_id) DO UPDATE
         SET status = $2,
             next_check_at = CASE WHEN $2 = 'pending' THEN "SiteUtility".next_check_at ELSE NULL END,
             updated_at = now()`,
        [siteId, nextUtilityStatus]
      );
      const siteTz = (await client.query<{ timezone: string }>(
        'SELECT timezone FROM "Site" WHERE id = $1',
        [siteId]
      )).rows[0]?.timezone ?? 'UTC';
      const today = siteLocalDateString(new Date(), siteTz);
      const spans = await loadExistingSpans(client, siteId);
      const coveringToday = spans.find(s => s.effectiveFrom <= today && (s.effectiveTo === null || s.effectiveTo >= today));

      if (coveringToday && isProtectedSpan(coveringToday)) {
        logEvent('info', 'tariff.tesla_sync.divergence_detected', {
          latestTariffId: newTariffId,
          activeManualTariffId: coveringToday.tariffId,
          contentHashChanged: true,
        });
      } else {
        // A site's first plan covers the history already archived, as the historic-tariffs migration
        // did for first plans; the URDB anchor then labels that start `history_start`.
        const effectiveFrom = spans.length === 0 ? await firstArchivedDay(client, siteId, siteTz, today) : today;
        const nextProtected = spans.find(s => isProtectedSpan(s) && s.effectiveFrom > effectiveFrom);
        const effectiveTo = nextProtected ? addCalendarDays(nextProtected.effectiveFrom, -1) : null;
        const selectionId = await insertTariffSelectionOnClient(client, {
          siteId,
          scope: 'actual',
          tariffId: newTariffId,
          effectiveFrom,
          effectiveTo,
          source: 'tesla',
          choiceKind: 'automatic',
          candidateKind: 'tesla_sync',
          selectedByUserId: null,
          exportRateProvenance: 'tesla',
          selectedContentHash: newHash,
        });
        await applySpanMutationPlan(client, siteId, computeSpanMutations(spans, {
          tariffId: newTariffId,
          source: 'tesla',
          effectiveFrom,
          effectiveTo,
          updatedByUserId: null,
          ...(selectionId !== null ? { selectionId, choiceKind: 'automatic' as const } : {}),
        }));
        // Today's samples may already be priced under the previous plan, and when the new span is
        // now the earliest it also reprices the days before it. The cron runner picks the job up.
        reattribution = { siteId, fromDate: effectiveFrom, toDate: effectiveTo, requestedByUserId: null, trigger: 'tesla_sync' };
      }

      const estimateChanges = (await applyEstimatesOnClient(client, siteId, today)).changed;
      for (const range of estimateChanges) {
        if (!reattribution) reattribution = { siteId, fromDate: range.from, toDate: range.to, requestedByUserId: null, trigger: 'tesla_sync' };
        else {
          if (range.from < reattribution.fromDate) reattribution.fromDate = range.from;
          if (reattribution.toDate !== null && (range.to === null || range.to > reattribution.toDate)) reattribution.toDate = range.to;
        }
      }
      if (reattribution) queued = await enqueueReattributionOnClient(client, reattribution);
      await bumpSiteTimelineRevisionOnClient(client, siteId);
      await client.query('COMMIT');
      changed = true;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    if (changed) {
      new SiteRepo().invalidateCache(siteId);
      if (reattribution && queued) logReattributionEnqueued(reattribution, queued);
    }
    return changed;
  }
}
