import { unstable_cache } from 'next/cache';
import { formatSiteDate } from './date-utils';
import { effectiveTariffIdSql } from './effective-tariff-sql';
import { pool, Site, SiteWithTariffs, Tariff, TariffSeason } from './db';
import { getRequestContext } from './request-context';
import { latestStoredSampleSql } from './latest-stored-sample-sql';
import { UPSERT_SITE_SQL } from './site-upsert-sql';
import { decryptToken } from './token-crypto';
import { siteMembershipEnabled } from './site-membership-flag';
import { logEvent } from './observability';
import { sweepAfterDeletion } from './history-archive/post-delete-sweep';
import { HistoryOnboardingRepo } from './history-onboarding-repo';
import { isNextCacheUnavailableError, revalidateSiteConfig, siteConfigTag } from './next-cache-utils';
import { createHash } from 'node:crypto';
import { siteAuthLostSql, siteAuthRestoredSql, siteConnectionUserSql } from './site-outage-sql';

// Use global cache to persist across reloads in dev
interface SiteCacheEntry {
    data: SiteWithTariffs;
    expires: number;
    effectiveDate: string;
}

interface CrossInstanceSiteConfig {
    site: SiteWithTariffs;
    effectiveDate: string;
}

const globalForCache = global as unknown as { siteCache: Map<string, SiteCacheEntry> };
const siteCache = globalForCache.siteCache || new Map<string, SiteCacheEntry>();
if (process.env.NODE_ENV !== 'production') globalForCache.siteCache = siteCache;
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const SITE_CONFIG_REVALIDATE_SECONDS = 60 * 60 * 24;

function rehydrateSiteWithTariffs(site: SiteWithTariffs): SiteWithTariffs {
    return {
        ...site,
        updated: new Date(site.updated),
        installed: new Date(site.installed),
        billing_start_day_confirmed_at: site.billing_start_day_confirmed_at
            ? new Date(site.billing_start_day_confirmed_at)
            : null,
        tariffs: site.tariffs.map(tariff => ({
            ...tariff,
            updated: new Date(tariff.updated),
        })),
    };
}

interface SiteIdRow {
    id: string;
}

export interface SiteQueryOptions {
    includeJson?: boolean;
    includeTokens?: boolean;
}

export interface SiteHistoryOverview {
    id: string;
    name: string;
    timezone: string;
    installed: Date;
    owner_email: string | null;
    history_backfill_from: Date | null;
    history_migrated_at: Date | null;
    archived_days: number;
    first_archived_day: Date | null;
    last_archived_day: Date | null;
    last_energy_at: Date | null;
}

const SITE_BASE_COLUMNS = 'id, user_id, name, utility, updated, installed, timezone, billing_start_day, billing_start_day_confirmed_at, timezone_display_mode, sankey_renderer, last_live_refresh_at, last_live_claim_at, live_status_cache';
const SITE_COLUMNS_WITH_JSON = `${SITE_BASE_COLUMNS}, json`;
const SITE_SUMMARY_COLUMNS = 'id, name';

/** A site as a list or redirect needs it: no tariff tree, live cache or JSON. */
export type SiteSummary = Pick<Site, 'id' | 'name'>;

/** Which sites user `$1` may read; the membership flag picks the source. */
function userSitesPredicate(): string {
    return siteMembershipEnabled()
        ? 'id IN (SELECT site_id FROM "SiteMember" WHERE user_id = $1)'
        : 'user_id = $1';
}

/** A site gap-heal checks, with its owner's last auth outage window. */
export type GapHealSite = { id: string; timezone: string; installed: Date; auth_lost_at: Date | null; auth_restored_at: Date | null };

interface ImportLockClaim {
    siteId: string;
    lockId: string;
    lockDurationMs?: number;
    force?: boolean;
    minIntervalMs?: number;
}

export class SiteRepo {
    // === Queries ===
    /** One narrow row for the fast foreground path; no tariff tree or site JSON. */
    async getLiveRefreshState(siteId: string): Promise<Pick<Site, 'id' | 'last_live_refresh_at' | 'live_status_cache'> | undefined> {
        const { rows } = await pool.query<Pick<Site, 'id' | 'last_live_refresh_at' | 'live_status_cache'>>(`
            SELECT id, last_live_refresh_at, live_status_cache
            FROM "Site"
            WHERE id = $1
        `, [siteId]);
        return rows[0];
    }

    async getSitesForUser(userId: string, options?: SiteQueryOptions): Promise<Site[]> {
        const columns = options?.includeJson ? SITE_COLUMNS_WITH_JSON : SITE_BASE_COLUMNS;
        const { rows } = await pool.query(`SELECT ${columns} FROM "Site" WHERE ${userSitesPredicate()} ORDER BY id`, [userId]);
        return rows as Site[];
    }

    /** The user's sites as id and name only, in getSitesForUser's order. */
    async getSiteSummariesForUser(userId: string): Promise<SiteSummary[]> {
        const { rows } = await pool.query<SiteSummary>(`SELECT ${SITE_SUMMARY_COLUMNS} FROM "Site" WHERE ${userSitesPredicate()} ORDER BY id`, [userId]);
        return rows;
    }

    /** Rows for an already-authorized ID set; IDs with no row are dropped. Empty set = no query. */
    async getSitesByIds(siteIds: string[], options?: SiteQueryOptions): Promise<Site[]> {
        if (siteIds.length === 0) return [];
        const columns = options?.includeJson ? SITE_COLUMNS_WITH_JSON : SITE_BASE_COLUMNS;
        const { rows } = await pool.query(`SELECT ${columns} FROM "Site" WHERE id = ANY($1::text[]) ORDER BY id`, [siteIds]);
        return rows as Site[];
    }

    /** The given sites as id and name only; IDs with no site row are absent. */
    async getSiteSummariesByIds(siteIds: string[]): Promise<SiteSummary[]> {
        if (siteIds.length === 0) return [];
        const { rows } = await pool.query<SiteSummary>(`SELECT ${SITE_SUMMARY_COLUMNS} FROM "Site" WHERE id = ANY($1::text[]) ORDER BY id`, [siteIds]);
        return rows;
    }

    /** Legacy no-JWT callers prove access with Tesla's product list. */
    async getSiteIdsForTeslaIds(teslaIds: string[]): Promise<string[]> {
        if (teslaIds.length === 0) return [];
        const { rows } = await pool.query<SiteIdRow>(`
            SELECT DISTINCT site_id AS id FROM "SiteMember"
            WHERE tesla_energy_site_id = ANY($1::text[])
        `, [teslaIds]);
        return rows.map(row => row.id);
    }

    /** Move a broken site connection to a usable member, without disturbing a healthy grant. */
    async repairConnection(siteId: string): Promise<string | null> {
        const moved = await this.repairConnections(siteId);
        return moved[0]?.user_id ?? null;
    }

    /** Batch failover before cron site selection; each site's candidate is chosen independently. */
    async repairAllConnections(): Promise<number> {
        return (await this.repairConnections(null)).length;
    }

    private async repairConnections(siteId: string | null): Promise<{ site_id: string; user_id: string }[]> {
        if (!siteMembershipEnabled()) return [];
        const { rows } = await pool.query<{ site_id: string; previous_user_id: string | null; user_id: string }>(`
            WITH site_state AS (
                SELECT s.id, s.tesla_connection_user_id AS previous_user_id,
                       old.auth_lost_at AS previous_auth_lost_at, s.last_live_refresh_at
                FROM "Site" s
                LEFT JOIN "User" old ON old.id = s.tesla_connection_user_id
                WHERE ($1::text IS NULL OR s.id = $1) AND (
                    s.tesla_connection_user_id IS NULL OR old.id IS NULL
                    OR old.is_active IS NOT TRUE OR old.refresh_token IS NULL
                    OR old.refresh_token = '' OR old.auth_status = 'revoked'
                    OR old.tesla_refresh_state IN ('uncertain', 'reconnect_required')
                )
            ), candidate AS (
                SELECT state.id, next.user_id FROM site_state state
                CROSS JOIN LATERAL (
                    SELECT m.user_id FROM "SiteMember" m
                    JOIN "User" u ON u.id = m.user_id
                    WHERE m.site_id = state.id
                      AND u.is_active = true AND NULLIF(u.refresh_token, '') IS NOT NULL
                      AND u.auth_status IS DISTINCT FROM 'revoked'
                      AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
                      AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
                    ORDER BY (m.commands_denied_at IS NOT NULL), m.joined_at, m.user_id
                    LIMIT 1
                ) next
            ), moved AS (
                UPDATE "Site" s SET tesla_connection_user_id = c.user_id,
                    user_id = c.user_id,
                    connection_lost_at = COALESCE(state.previous_auth_lost_at,
                        CASE WHEN state.last_live_refresh_at > 0
                             THEN to_timestamp(state.last_live_refresh_at::double precision / 1000) END),
                    connection_restored_at = now()
                FROM site_state state JOIN candidate c ON c.id = state.id
                WHERE s.id = state.id
                  AND s.tesla_connection_user_id IS NOT DISTINCT FROM state.previous_user_id
                  AND s.tesla_connection_user_id IS DISTINCT FROM c.user_id
                RETURNING s.id AS site_id, state.previous_user_id, c.user_id
            ) SELECT site_id, previous_user_id, user_id FROM moved
        `, [siteId]);
        const accountId = (id: string | null) => id ? createHash('sha256').update(id).digest('hex').slice(0, 16) : null;
        for (const moved of rows) {
            this.invalidateCache(moved.site_id);
            logEvent('info', 'site.connection.moved', { siteId: moved.site_id,
                previousAccountId: accountId(moved.previous_user_id), accountId: accountId(moved.user_id) });
            await new HistoryOnboardingRepo().resumePausedForSite(moved.site_id).catch(() => 0);
        }
        return rows;
    }

    /** Record a successful product-list observation without moving an ID changed by another login. */
    async touchMember(siteId: string, userId: string, teslaId: string, fetchedAt: Date): Promise<boolean> {
        const result = await pool.query(`UPDATE "SiteMember"
            SET last_seen_in_tesla_at = GREATEST(last_seen_in_tesla_at, $4::timestamptz)
            WHERE site_id = $1 AND user_id = $2 AND tesla_energy_site_id = $3`,
        [siteId, userId, teslaId, fetchedAt]);
        return result.rowCount === 1;
    }

    /** A fresh-site placeholder survives a failed tariff import, so the next login can finish it. */
    async needsInitialImport(siteId: string): Promise<boolean> {
        const { rows } = await pool.query<{ missing: boolean }>(`
            SELECT NOT EXISTS (SELECT 1 FROM "Tariff" WHERE site_id = $1 AND is_current) AS missing
            FROM "Site" WHERE id = $1`, [siteId]);
        return rows[0]?.missing === true;
    }

    /** Remove only the membership checked by an older successful product list. Site history survives. */
    async removeMemberIfMissing(siteId: string, userId: string, teslaId: string, fetchedAt: Date): Promise<boolean> {
        return this.removeMember(siteId, userId, teslaId, fetchedAt, false);
    }

    /** An old dead grant can leave only when another member was recently seen on Tesla. */
    async removeDeadMember(siteId: string, userId: string, teslaId: string): Promise<boolean> {
        return this.removeMember(siteId, userId, teslaId, new Date(), true);
    }

    private async removeMember(siteId: string, userId: string, teslaId: string,
        fetchedAt: Date, deadGrant: boolean): Promise<boolean> {
        const client = await pool.connect();
        let removed = false;
        let endedHold = false;
        try {
            await client.query('BEGIN');
            await client.query('SELECT id FROM "Site" WHERE id = $1 FOR UPDATE', [siteId]);
            if (deadGrant) await client.query('SELECT id FROM "User" WHERE id = $1 FOR UPDATE', [userId]);
            const removalCondition = deadGrant
                ? `AND last_seen_in_tesla_at < now() - interval '14 days'
                   AND EXISTS (SELECT 1 FROM "User" u WHERE u.id = $2
                       AND u.auth_lost_at < now() - interval '14 days'
                       AND (u.is_active IS NOT TRUE OR NULLIF(u.refresh_token, '') IS NULL
                            OR u.auth_status = 'revoked'
                            OR u.tesla_refresh_state IN ('uncertain', 'reconnect_required')))
                   AND EXISTS (SELECT 1 FROM "Site" self
                       JOIN "Site" other_site ON other_site.id = self.id
                           OR (self.tesla_hardware_id IS NOT NULL
                               AND other_site.tesla_hardware_id = self.tesla_hardware_id)
                       JOIN "SiteMember" other ON other.site_id = other_site.id
                       JOIN "User" survivor ON survivor.id = other.user_id
                       WHERE self.id = $1 AND other.user_id <> $2
                         AND other.last_seen_in_tesla_at >= now() - interval '2 days'
                         AND survivor.is_active = true AND NULLIF(survivor.refresh_token, '') IS NOT NULL
                         AND survivor.auth_status IS DISTINCT FROM 'revoked'
                         AND survivor.tesla_refresh_state IS DISTINCT FROM 'uncertain'
                         AND survivor.tesla_refresh_state IS DISTINCT FROM 'reconnect_required')`
                : 'AND last_seen_in_tesla_at < $4::timestamptz';
            const result = await client.query(`DELETE FROM "SiteMember"
                WHERE site_id = $1 AND user_id = $2 AND tesla_energy_site_id = $3
                  ${removalCondition} RETURNING site_id`,
            deadGrant ? [siteId, userId, teslaId] : [siteId, userId, teslaId, fetchedAt]);
            if (result.rowCount === 1) {
                removed = true;
                await client.query(`UPDATE "Site" SET user_id = NULL
                    WHERE id = $1 AND user_id = $2`, [siteId, userId]);
                await client.query(`UPDATE "BatteryHoldActivity" a
                    SET delivery_state = 'disabled', disabled_reason = 'membership_removed',
                        push_token = NULL, claim_owner = NULL, claim_expires_at = NULL, updated_at = now()
                    FROM "BatteryHold" h
                    WHERE h.id = a.hold_id AND h.site_id = $1 AND a.user_id = $2`, [siteId, userId]);
                await client.query(`DELETE FROM "TrmnlInstallation"
                    WHERE site_id = $1 AND installed_by_user_id = $2`, [siteId, userId]);
                const ended = await client.query(`UPDATE "BatteryHold" h
                    SET status = 'cancelled', restore_reason = 'no_members', restored_at = now()
                    WHERE h.site_id = $1 AND h.status = 'active'
                      AND NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = $1)`, [siteId]);
                endedHold = (ended.rowCount ?? 0) > 0;
                // Last member gone: start the retention clock and release the hardware once
                // another site that has a member owns it.
                await client.query(`UPDATE "Site" s
                    SET orphaned_at = COALESCE(s.orphaned_at, now()),
                        tesla_hardware_id = CASE
                            WHEN s.tesla_hardware_id IS NOT NULL AND EXISTS (
                                SELECT 1 FROM "Site" other
                                JOIN "SiteMember" m ON m.site_id = other.id
                                WHERE other.id <> s.id AND other.tesla_hardware_id = s.tesla_hardware_id
                            ) THEN NULL
                            ELSE s.tesla_hardware_id
                        END
                    WHERE s.id = $1
                      AND NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id)`, [siteId]);
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        if (removed) {
            this.invalidateCache(siteId);
            logEvent('info', 'site.member.removed', {
                siteId, accountId: createHash('sha256').update(userId).digest('hex').slice(0, 16),
            });
            if (endedHold) logEvent('warn', 'battery-hold.ended-no-members', { siteId });
            await this.repairConnection(siteId);
        }
        return removed;
    }

    async getSitesWithTariffs(siteIds: string[], options?: SiteQueryOptions): Promise<SiteWithTariffs[]> {
        if (siteIds.length === 0) return [];

        const now = Date.now();
        const requestCtx = getRequestContext();
        const results: SiteWithTariffs[] = [];
        const uncachedIds: string[] = [];

        // When includeTokens is requested, always hit the DB to get fresh auth_status.
        // The global cache can serve stale auth_status (e.g., after external recovery scripts
        // reset users from 'revoked' to 'active'), which would cause the markup endpoint to
        // continue showing re-auth QR codes for up to 15 minutes.
        for (const id of siteIds) {
            if (options?.includeTokens) {
                uncachedIds.push(id);
                continue;
            }

            const reqCached = requestCtx.siteCache.get(id);
            if (reqCached && (!options?.includeJson || reqCached.json !== undefined)) {
                results.push(reqCached);
                continue;
            }
            const cached = siteCache.get(id);
            if (
                cached
                && cached.expires > now
                && cached.effectiveDate === formatSiteDate(new Date(now), cached.data.timezone)
                && (!options?.includeJson || cached.data.json !== undefined)
            ) {
                requestCtx.siteCache.set(id, cached.data);
                results.push(cached.data);
                continue;
            }
            uncachedIds.push(id);
        }

        if (uncachedIds.length > 0) {
            const canUseDataCache = !options?.includeTokens && !options?.includeJson && uncachedIds.length === 1;
            const fresh = canUseDataCache
                ? await this.loadSiteConfigCrossInstance(uncachedIds[0]).then(site => (site ? [site] : []))
                : await this.loadSitesFromDB(uncachedIds, options);
            for (const site of fresh) {
                // Don't populate the global cache when tokens/auth_status are included —
                // those fields can change outside this process and shouldn't be cached.
                if (!options?.includeTokens) {
                    siteCache.set(site.id, {
                        data: site,
                        expires: now + CACHE_TTL_MS,
                        effectiveDate: formatSiteDate(new Date(now), site.timezone),
                    });
                    requestCtx.siteCache.set(site.id, site);
                }
                results.push(site);
            }
        }

        const inputOrder = new Map(siteIds.map((id, i) => [id, i]));
        results.sort((a, b) => (inputOrder.get(a.id) ?? 0) - (inputOrder.get(b.id) ?? 0));
        return results;
    }

    async getSite(siteId: string, options?: SiteQueryOptions): Promise<SiteWithTariffs | undefined> {
        const results = await this.getSitesWithTariffs([siteId], options);
        return results[0];
    }

    private async loadSiteConfigCrossInstance(siteId: string): Promise<SiteWithTariffs | undefined> {
        const loadEntry = async (): Promise<CrossInstanceSiteConfig | null> => {
            const rows = await this.loadSitesFromDB([siteId]);
            const site = rows[0];
            if (!site) return null;
            return { site, effectiveDate: formatSiteDate(new Date(), site.timezone) };
        };
        const baseLoader = unstable_cache(
            loadEntry,
            ['site-config', siteId],
            {
                tags: [siteConfigTag(siteId)],
                revalidate: SITE_CONFIG_REVALIDATE_SECONDS,
            },
        );
        let loaded: CrossInstanceSiteConfig | null;
        try {
            loaded = await baseLoader();
            if (loaded) {
                // `effectiveTariffIdSql` depends on the site's current local date.
                // Once site-local midnight passes, switch to a date-keyed entry so
                // scheduled tariff changes take effect immediately across all instances.
                const currentLocalDate = formatSiteDate(new Date(), loaded.site.timezone);
                if (loaded.effectiveDate !== currentLocalDate) {
                    const dayLoader = unstable_cache(
                        loadEntry,
                        ['site-config-day', siteId, currentLocalDate],
                        {
                            tags: [siteConfigTag(siteId)],
                            revalidate: SITE_CONFIG_REVALIDATE_SECONDS,
                        },
                    );
                    loaded = await dayLoader();
                }
            }
        } catch (error) {
            if (!isNextCacheUnavailableError(error)) throw error;
            loaded = await loadEntry();
        }
        return loaded ? rehydrateSiteWithTariffs(loaded.site) : undefined;
    }

    private async loadSitesFromDB(siteIds: string[], options?: SiteQueryOptions): Promise<SiteWithTariffs[]> {
        const includeLiveCols = Boolean(options?.includeJson || options?.includeTokens);
        const liveCols = includeLiveCols
            ? ', s.last_live_refresh_at, s.last_live_claim_at, s.live_status_cache'
            : '';
        const jsonCol = options?.includeJson ? ', s.json' : '';
        const tokenCols = options?.includeTokens ? ', u.id AS token_owner_id, u.access_token, u.refresh_token, u.auth_status, u.fleet_api_base_url, u.tesla_refresh_state, u.refresh_lock_expires' : '';
        const userJoin = options?.includeTokens ? 'LEFT JOIN "User" u ON u.id = s.tesla_connection_user_id' : '';
        // Site-level columns are fetched one row per site, separately from the
        // tariff tree. Selecting them through the Site × Tariff × Season ×
        // Schedule join repeats the wide values (json blob, Tesla tokens,
        // live_status_cache) on every join row, multiplying DB egress by the
        // schedule count on hot paths like the TRMNL markup poll.
        const siteSql = `
            SELECT
                s.id, s.user_id, s.name, s.utility, s.updated, s.installed,
                s.timezone, s.billing_start_day, s.billing_start_day_confirmed_at, s.timezone_display_mode, s.sankey_renderer${liveCols}${jsonCol}${tokenCols}
            FROM "Site" s
            ${userJoin}
            WHERE s.id = ANY($1::text[])
        `;
        const tariffSql = `
            SELECT
                t.id          AS tariff_id,
                t.name        AS tariff_name,
                t.updated     AS tariff_updated,
                t.site_id     AS tariff_site_id,
                ts.id         AS season_id,
                ts.name       AS season_name,
                ts.from_month, ts.from_day, ts.to_month, ts.to_day,
                ts.buy_rate   AS season_buy_rate,
                ts.sell_rate  AS season_sell_rate,
                sch.id        AS schedule_id,
                sch.name      AS schedule_name,
                sch.buy_rate  AS schedule_buy_rate,
                sch.sell_rate AS schedule_sell_rate,
                sch.from_day_of_week, sch.from_hour, sch.from_minute,
                sch.to_day_of_week,   sch.to_hour,  sch.to_minute
            FROM "Tariff" t
            LEFT JOIN "TariffSeason"   ts  ON ts.tariff_id  = t.id
            LEFT JOIN "TariffSchedule" sch ON sch.season_id = ts.id
            WHERE t.site_id = ANY($1::text[]) AND t.id = ${effectiveTariffIdSql('t.site_id')}
        `;
        const [siteRes, tariffRes] = await Promise.all([
            pool.query(siteSql, [siteIds]),
            pool.query(tariffSql, [siteIds]),
        ]);
        return this.assembleFromRows(siteRes.rows, tariffRes.rows, options);
    }

    private assembleFromRows(
        siteRows: Record<string, unknown>[],
        tariffRows: Record<string, unknown>[],
        options?: SiteQueryOptions
    ): SiteWithTariffs[] {
        // Tariff/season IDs are global serial PKs — safe to use as cross-site map keys.
        const siteMap = new Map<string, SiteWithTariffs>();
        const tariffMap = new Map<number, Tariff>();
        const seasonMap = new Map<number, TariffSeason>();

        for (const row of siteRows) {
            const siteId = row.id as string;
            if (siteMap.has(siteId)) continue;
            siteMap.set(siteId, {
                id: siteId,
                user_id: (row.user_id as string | null) ?? null,
                name: row.name as string,
                utility: (row.utility as string | null) ?? null,
                updated: new Date(row.updated as string | Date),
                installed: new Date(row.installed as string | Date),
                timezone: row.timezone as string,
                billing_start_day: row.billing_start_day as number,
                billing_start_day_confirmed_at: (row.billing_start_day_confirmed_at as Date | null | undefined) ?? null,
                timezone_display_mode: (row.timezone_display_mode as 'SITE' | 'BROWSER') ?? undefined,
                sankey_renderer: (row.sankey_renderer as string) ?? undefined,
                last_live_refresh_at: row.last_live_refresh_at != null ? Number(row.last_live_refresh_at) : undefined,
                last_live_claim_at: row.last_live_claim_at != null ? Number(row.last_live_claim_at) : undefined,
                live_status_cache: row.live_status_cache ?? undefined,
                json: options?.includeJson ? row.json : undefined,
                token_owner_id: options?.includeTokens ? (row.token_owner_id as string | null) ?? null : undefined,
                access_token: options?.includeTokens ? decryptToken((row.access_token as string | null) ?? null, 'access_token', row.token_owner_id as string) : undefined,
                refresh_token: options?.includeTokens ? decryptToken((row.refresh_token as string | null) ?? null, 'refresh_token', row.token_owner_id as string) : undefined,
                tesla_refresh_state: options?.includeTokens ? row.tesla_refresh_state as SiteWithTariffs['tesla_refresh_state'] : undefined,
                refresh_lock_expires: options?.includeTokens ? Number(row.refresh_lock_expires) : undefined,
                auth_status: options?.includeTokens ? (row.auth_status as string | null) ?? null : undefined,
                fleet_api_base_url: options?.includeTokens ? (row.fleet_api_base_url as string | null) ?? null : undefined,
                tariffs: [],
            });
        }

        for (const row of tariffRows) {
            const site = siteMap.get(row.tariff_site_id as string);
            if (!site || row.tariff_id == null) continue;
            const tariffId = Number(row.tariff_id);
            if (!tariffMap.has(tariffId)) {
                const tariff: Tariff = {
                    id: tariffId,
                    site_id: row.tariff_site_id as string,
                    updated: new Date(row.tariff_updated as string | Date),
                    name: (row.tariff_name as string | null) ?? null,
                    seasons: [],
                };
                tariffMap.set(tariffId, tariff);
                site.tariffs.push(tariff);
            }
            const tariff = tariffMap.get(tariffId)!;

            if (row.season_id == null) continue;
            const seasonId = Number(row.season_id);
            if (!seasonMap.has(seasonId)) {
                const season: TariffSeason = {
                    id: seasonId,
                    tariff_id: tariffId,
                    name: (row.season_name as string | null) ?? null,
                    from_month: row.from_month as number,
                    from_day: row.from_day as number,
                    to_month: row.to_month as number,
                    to_day: row.to_day as number,
                    buy_rate: row.season_buy_rate as number,
                    sell_rate: row.season_sell_rate as number,
                    schedules: [],
                };
                seasonMap.set(seasonId, season);
                tariff.seasons!.push(season);
            }
            const season = seasonMap.get(seasonId)!;

            if (row.schedule_id == null) continue;
            season.schedules!.push({
                id: Number(row.schedule_id),
                season_id: seasonId,
                name: (row.schedule_name as string | null) ?? null,
                buy_rate: row.schedule_buy_rate != null ? Number(row.schedule_buy_rate) : null,
                sell_rate: row.schedule_sell_rate != null ? Number(row.schedule_sell_rate) : null,
                from_day_of_week: row.from_day_of_week as number | null,
                from_hour: row.from_hour as number | null,
                from_minute: row.from_minute as number | null,
                to_day_of_week: row.to_day_of_week as number | null,
                to_hour: row.to_hour as number | null,
                to_minute: row.to_minute as number | null,
            });
        }

        return Array.from(siteMap.values());
    }

    async getSiteIds(): Promise<string[]> {
        const { rows } = await pool.query<SiteIdRow>('SELECT id FROM "Site"');
        return rows.map((r) => r.id);
    }

    /**
     * Sites in recent use or whose last auth outage ended recently, whose owner
     * can still call Tesla (active, has a
     * refresh token, not revoked), least recently imported first so a
     * time-bounded gap heal round-robins across runs. "In use" means a live
     * status refresh since `activeSinceMs`: only demand paths set it (web,
     * mobile, TRMNL markup, active battery holds), never the heal itself.
     * A restore since `restoredSinceMs` also qualifies an idle site, provided
     * the last recorded outage ended and the account is currently active.
     */
    async getSitesForGapHeal(activeSinceMs: number, restoredSinceMs: number): Promise<GapHealSite[]> {
        const lost = siteAuthLostSql();
        const restored = siteAuthRestoredSql();
        const { rows } = await pool.query<GapHealSite>(`
            SELECT s.id, s.timezone, s.installed, ${lost} AS auth_lost_at, ${restored} AS auth_restored_at
            FROM "Site" s
            LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()}
            WHERE u.is_active = true
              AND u.refresh_token IS NOT NULL
              AND u.auth_status IS DISTINCT FROM 'revoked'
              AND (u.tesla_refresh_state = 'ready'
                   -- An expired lease is a dead worker: healing reaches the
                   -- refresh path that recovers it.
                   OR (u.tesla_refresh_state = 'in_flight' AND u.refresh_lock_expires <= $3))
              AND (s.last_live_refresh_at >= $1
                   OR (u.auth_status = 'active'
                       AND ${lost} IS NOT NULL
                       AND ${restored} > ${lost}
                       AND ${restored} >= to_timestamp($2::double precision / 1000)))
            ORDER BY s.last_import_at ASC NULLS FIRST, s.id
        `, [activeSinceMs, restoredSinceMs, Date.now()]);
        return rows;
    }

    async getSites(options?: SiteQueryOptions): Promise<Site[]> {
        const columns = options?.includeJson ? SITE_COLUMNS_WITH_JSON : SITE_BASE_COLUMNS;
        const { rows } = await pool.query(`SELECT ${columns} FROM "Site"`);
        return rows as Site[];
    }

    /**
     * Currency code for a site, extracted from Site.json in SQL so hot paths
     * (TRMNL markup polls) don't transfer the whole EnergySiteInfo blob just
     * to read one field.
     */
    async getSiteCurrencyCode(siteId: string): Promise<string | null> {
        const res = await pool.query(
            `SELECT json -> 'tariff_content_v2' ->> 'currency' AS currency FROM "Site" WHERE id = $1`,
            [siteId]
        );
        return res.rows[0]?.currency ?? null;
    }

    // === Queries ===
    async getSiteJson(siteId: string): Promise<unknown | null> {
        const res = await pool.query('SELECT json FROM "Site" WHERE id = $1', [siteId]);
        if (res.rows.length === 0) return null;
        return res.rows[0].json ?? null;
    }

    // === Commands ===
    async updateSiteBillingDay(siteId: string, day: number) {
        await pool.query('UPDATE "Site" SET billing_start_day = $1, billing_start_day_confirmed_at = now() WHERE id = $2', [day, siteId]);
        this.invalidateCache(siteId);
    }

    async updateSiteTimezoneDisplayMode(siteId: string, mode: 'SITE' | 'BROWSER') {
        await pool.query('UPDATE "Site" SET timezone_display_mode = $1 WHERE id = $2', [mode, siteId]);
        this.invalidateCache(siteId);
    }

    async updateSiteSankeyRenderer(siteId: string, rendererId: string) {
        await pool.query('UPDATE "Site" SET sankey_renderer = $1 WHERE id = $2', [rendererId, siteId]);
        this.invalidateCache(siteId);
    }

    async assignSiteToUser(siteId: string, userId: string): Promise<void> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const site = await client.query('SELECT id FROM "Site" WHERE id = $1 FOR UPDATE', [siteId]);
            if (site.rowCount !== 1) throw new Error(`Site ${siteId} not found`);
            // Before the sharing cutover there is exactly one member per row.
            await client.query('DELETE FROM "SiteMember" WHERE site_id = $1 AND user_id <> $2', [siteId, userId]);
            await client.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
                VALUES ($1, $2, $1)
                ON CONFLICT (site_id, user_id) DO UPDATE
                SET tesla_energy_site_id = EXCLUDED.tesla_energy_site_id,
                    last_seen_in_tesla_at = now()`, [siteId, userId]);
            await client.query('UPDATE "Site" SET user_id = $1, tesla_connection_user_id = $1, orphaned_at = NULL WHERE id = $2', [userId, siteId]);
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        this.invalidateCache(siteId);
    }

    /** A successful product list is the authority for the pre-sharing owner rows. */
    async removeSitesMissingFromTesla(userId: string, listedTeslaIds: string[], fetchedAt: Date): Promise<string[]> {
        const { rows } = await pool.query<{ site_id: string }>(`
            WITH removed AS (
                DELETE FROM "SiteMember"
                WHERE user_id = $1
                  AND NOT (tesla_energy_site_id = ANY($2::text[]))
                  AND last_seen_in_tesla_at < $3
                RETURNING site_id
            )
            UPDATE "Site" s SET
                user_id = CASE WHEN s.user_id = $1 THEN NULL ELSE s.user_id END,
                orphaned_at = CASE
                    -- The CTE's deletes are invisible here, and every removed row is this user's,
                    -- so any other member's row means the site still has someone.
                    WHEN NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id AND m.user_id <> $1)
                    THEN COALESCE(s.orphaned_at, now())
                    ELSE s.orphaned_at
                END
            FROM removed r
            WHERE s.id = r.site_id
            RETURNING s.id AS site_id
        `, [userId, listedTeslaIds, fetchedAt]);
        for (const row of rows) this.invalidateCache(row.site_id);
        return rows.map(row => row.site_id);
    }

    /**
     * Permanently deletes memberless sites orphaned for more than 30 days. Archives go first so
     * their summaries cascade before the Site row (and its tariffs) disappear.
     */
    async purgeOrphanedSites(limit = 20): Promise<string[]> {
        const client = await pool.connect();
        let purgedIds: string[] = [];
        try {
            await client.query('BEGIN');
            const eligible = await client.query<{ id: string }>(`
                SELECT s.id
                FROM "Site" s
                WHERE s.orphaned_at < now() - interval '30 days'
                  AND NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id)
                  AND NOT EXISTS (
                      SELECT 1 FROM "BatteryHoldStartClaim" c
                      WHERE c.claim_key = COALESCE(s.tesla_hardware_id, 'site:' || s.id)
                        AND c.expires_at > clock_timestamp()
                  )
                ORDER BY s.id
                LIMIT $1
                FOR UPDATE
            `, [limit]);
            purgedIds = eligible.rows.map(row => row.id);
            if (purgedIds.length > 0) {
                await client.query("SELECT set_config('pwusage.archive_delete_now', 'on', true)");
                await client.query('DELETE FROM "EnergyDayArchive" WHERE site_id = ANY($1::text[])', [purgedIds]);
                await client.query('DELETE FROM "Site" WHERE id = ANY($1::text[])', [purgedIds]);
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        for (const id of purgedIds) this.invalidateCache(id);
        if (purgedIds.length > 0) {
            await sweepAfterDeletion(purgedIds);
            logEvent('info', 'site.orphaned.purged', { purgedCount: purgedIds.length, siteIds: purgedIds });
        }
        return purgedIds;
    }

    async upsertSite(params: {
        id: string;
        name?: string | null;
        utility?: string | null;
        installed?: Date | string | null;
        timezone?: string | null;
        json?: unknown;
    }): Promise<string | undefined> {
        const name = (params.name && params.name.trim() !== '') ? params.name.trim() : 'Unnamed Site';
        const timezone = (params.timezone && params.timezone.trim() !== '') ? params.timezone.trim() : 'UTC';
        const hasInstalled = params.installed !== undefined && params.installed !== null && params.installed !== '';
        const installed = hasInstalled ? params.installed! : new Date().toISOString();

        const { rows } = await pool.query<{ timezone: string }>(UPSERT_SITE_SQL,
            [params.id, name, params.utility ?? null, installed, timezone, JSON.stringify(params.json ?? {}), hasInstalled]);
        this.invalidateCache(params.id);
        return rows?.[0]?.timezone;
    }


    async acquireImportLock(params: ImportLockClaim): Promise<boolean> {
        return await this.acquireImportLockWithPrevious(params) !== null;
    }

    /** Capture the previous stamp while acquiring the same row, so restoring it cannot erase another import's success. */
    async acquireImportLockWithPrevious(params: ImportLockClaim): Promise<{ previousImportAt: number | null } | null> {
        const { siteId, lockId, lockDurationMs = 60000, force = false, minIntervalMs = 0 } = params;
        const now = Date.now();
        const { rows } = await pool.query<{ last_import_at: string | null }>(`
            WITH previous AS MATERIALIZED (
                SELECT id, last_import_at
                FROM "Site"
                WHERE id = $4
                  AND ($5::boolean OR (
                      (import_lock_id IS NULL OR import_lock_expires < $3)
                      AND (last_import_at IS NULL OR $3 - last_import_at >= $6)
                  ))
                FOR UPDATE
            )
            UPDATE "Site" AS s
            SET import_lock_id = $1, import_lock_expires = $2, last_import_at = $3
            FROM previous p WHERE s.id = p.id
            RETURNING p.last_import_at
        `, [lockId, now + lockDurationMs, now, siteId, force, minIntervalMs]);
        const previous = rows[0];
        return previous ? { previousImportAt: previous.last_import_at === null ? null : Number(previous.last_import_at) } : null;
    }

    /**
     * Pass `restoreLastImportAt` to undo this attempt's stamp as well. The lock id
     * guards it: an attempt that lost its lock leaves the new holder's stamp alone.
     */
    async releaseImportLock(siteId: string, lockId: string, restoreLastImportAt?: number | null): Promise<boolean> {
        if (restoreLastImportAt !== undefined) {
            const restored = await pool.query(`
                UPDATE "Site"
                SET import_lock_id = NULL, import_lock_expires = 0, last_import_at = $3
                WHERE id = $1 AND import_lock_id = $2
            `, [siteId, lockId, restoreLastImportAt]);
            return (restored.rowCount ?? 0) > 0;
        }

        const result = await pool.query(`
            UPDATE "Site"
            SET import_lock_id = NULL, import_lock_expires = 0
            WHERE id = $1 AND import_lock_id = $2
        `, [siteId, lockId]);
        return (result.rowCount ?? 0) > 0;
    }

    /**
     * Atomically claim the right to refresh a site's live status across
     * serverless instances, using last_live_claim_at as a dedicated claim
     * marker so last_live_refresh_at is kept separate and only updated when
     * live_status_cache is actually written. Returns false when another
     * instance refreshed or claimed within minIntervalMs.
     */
    async claimLiveRefresh(siteId: string, nowMs: number, minIntervalMs: number): Promise<boolean> {
        const result = await pool.query(`
            UPDATE "Site"
            SET last_live_claim_at = $1
            WHERE id = $2
              AND (last_live_claim_at IS NULL OR last_live_claim_at <= $3)
        `, [nowMs, siteId, nowMs - minIntervalMs]);
        siteCache.delete(siteId);
        return (result.rowCount ?? 0) > 0;
    }

    /**
     * Undo a claimLiveRefresh after a failed fetch. Compare-and-set on the
     * claim value so a fresher write (e.g. a concurrent force refresh that
     * already called updateLiveStatusCache) is never clobbered.
     */
    async releaseLiveRefreshClaim(siteId: string, claimMs: number, previousMs: number | null): Promise<void> {
        await pool.query(`
            UPDATE "Site"
            SET last_live_claim_at = $1
            WHERE id = $2 AND last_live_claim_at = $3
        `, [previousMs, siteId, claimMs]);
        siteCache.delete(siteId);
    }


    async getImportStatus(siteId: string): Promise<{ isImporting: boolean; lastImportAt: number }> {
        const res = await pool.query('SELECT import_lock_id, import_lock_expires, last_import_at FROM "Site" WHERE id = $1', [siteId]);
        if (res.rows.length === 0) {
            return { isImporting: false, lastImportAt: 0 };
        }
        const row = res.rows[0];
        const now = Date.now();
        const isImporting = !!(row.import_lock_id && Number(row.import_lock_expires) >= now);
        const lastImportAt = row.last_import_at ? Number(row.last_import_at) : 0;
        return { isImporting, lastImportAt };
    }

    async updateLiveStatusCache(siteId: string, status: unknown, fetchedAt: number): Promise<void> {
        await pool.query(`
            UPDATE "Site"
            SET live_status_cache = $1, last_live_refresh_at = $2
            WHERE id = $3
        `, [JSON.stringify(status), fetchedAt, siteId]);
        siteCache.delete(siteId);
    }

    /**
     * First site-local day worth backfilling from Tesla. `installed` is the
     * hardware install; the days before utility provisioning never have data.
     * Kept out of SITE_BASE_COLUMNS: only history backfill reads it.
     */
    async getHistoryBackfillFrom(siteId: string): Promise<Date | null> {
        const { rows } = await pool.query<{ history_backfill_from: Date | null }>(
            'SELECT history_backfill_from FROM "Site" WHERE id = $1',
            [siteId]
        );
        return rows[0]?.history_backfill_from ?? null;
    }

    async setHistoryBackfillFrom(siteId: string, from: Date): Promise<void> {
        await pool.query(`
            UPDATE "Site"
            SET history_backfill_from = $2
            WHERE id = $1 AND (history_backfill_from IS NULL OR history_backfill_from < $2)
        `, [siteId, from]);
    }

    /** Stamped by scripts/migrate-site-history.ts after a complete --apply run. */
    async setHistoryMigratedAt(siteId: string, at: Date): Promise<void> {
        await pool.query('UPDATE "Site" SET history_migrated_at = $2 WHERE id = $1', [siteId, at]);
    }

    /**
     * Admin view of each site's history migration: owner, migration marker,
     * compact-archive coverage and latest energy sample. Ordered as the
     * migration's work queue: unmigrated sites with data in the last 7 days
     * first, then unmigrated sites gone quiet, then migrated sites; oldest
     * install first within each group. The archive aggregate reads only the
     * (site_id, day_start) primary key, never the archive payloads; the latest
     * sample (raw rows or day records) is two index lookups per site.
     */
    async getHistoryOverview(): Promise<SiteHistoryOverview[]> {
        const { rows } = await pool.query<SiteHistoryOverview>(`
            SELECT s.id, s.name, s.timezone, s.installed, u.email AS owner_email,
                s.history_backfill_from, s.history_migrated_at,
                COALESCE(a.archived_days, 0)::int AS archived_days,
                a.first_archived_day, a.last_archived_day, e.last_energy_at
            FROM "Site" s
            LEFT JOIN "User" u ON u.id = s.tesla_connection_user_id
            LEFT JOIN (
                SELECT site_id, count(*) AS archived_days,
                    min(day_start) AS first_archived_day, max(day_start) AS last_archived_day
                FROM "EnergyDayArchive" WHERE status IS DISTINCT FROM 'empty' GROUP BY site_id
            ) a ON a.site_id = s.id
            LEFT JOIN LATERAL (SELECT ${latestStoredSampleSql('s.id')} AS last_energy_at) e ON true
            ORDER BY s.history_migrated_at IS NOT NULL,
                (e.last_energy_at >= now() - interval '7 days') IS NOT TRUE,
                s.installed ASC, s.id
        `);
        return rows;
    }

    // Utility
    invalidateCache(siteId: string) {
        siteCache.delete(siteId);
        revalidateSiteConfig(siteId);
    }
}
