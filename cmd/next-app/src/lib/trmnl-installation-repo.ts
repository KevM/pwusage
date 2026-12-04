import { pool, TrmnlInstallation } from './db';
import { SiteRepo } from './site-repo';

export interface LoosePendingClaim {
    accessToken: string;
    maxAgeMs: number;
}

export class TrmnlInstallationRepo {
    // === Queries (Read Operations) ===
    async findById(id: number): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query('SELECT * FROM "TrmnlInstallation" WHERE id = $1', [id]);
        return rows[0] as TrmnlInstallation | undefined;
    }

    async findByUuid(uuid: string): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query('SELECT * FROM "TrmnlInstallation" WHERE uuid = $1', [uuid]);
        return rows[0] as TrmnlInstallation | undefined;
    }

    async findByUuidWithSite(
        uuid: string,
        options: { includeTokens?: boolean } = {}
    ): Promise<{ installation: TrmnlInstallation; site: import('./db').SiteWithTariffs } | undefined> {
        const installation = await this.findByUuid(uuid);
        if (!installation) return undefined;

        // Deliberately no includeJson: the markup poll is the hot caller and
        // only needs the currency code, which SiteRepo.getSiteCurrencyCode
        // extracts in SQL without transferring the EnergySiteInfo blob.
        const site = await new SiteRepo().getSite(installation.site_id, options);
        if (!site) return undefined;

        if (!options.includeTokens) {
            // Strip TRMNL tokens from the returned installation when not requested
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { access_token: _at, refresh_token: _rt, ...safe } = installation;
            return { installation: safe as TrmnlInstallation, site };
        }

        return { installation, site };
    }

    /** Every install on the site, in the order findBySiteId picks from (finished installs first, then newest). */
    async findAllBySiteId(siteId: string): Promise<TrmnlInstallation[]> {
        const { rows } = await pool.query(`
            SELECT * FROM "TrmnlInstallation"
            WHERE site_id = $1
            ORDER BY (plugin_setting_id IS NOT NULL) DESC, created_at DESC, id DESC
        `, [siteId]);
        return rows as TrmnlInstallation[];
    }

    async findBySiteId(siteId: string): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query(`
            SELECT * FROM "TrmnlInstallation" 
            WHERE site_id = $1 
            ORDER BY (plugin_setting_id IS NOT NULL) DESC, created_at DESC, id DESC
            LIMIT 1
        `, [siteId]);
        return rows[0] as TrmnlInstallation | undefined;
    }

    async findPendingByPluginId(
        pluginSettingId: number,
        options?: { requireVerified?: boolean }
    ): Promise<TrmnlInstallation | undefined> {
        const query = options?.requireVerified
            ? 'SELECT * FROM "TrmnlInstallation" WHERE plugin_setting_id = $1 AND uuid IS NULL AND plugin_setting_id_verified = true'
            : 'SELECT * FROM "TrmnlInstallation" WHERE plugin_setting_id = $1 AND uuid IS NULL';
        const { rows } = await pool.query(query, [pluginSettingId]);
        return rows[0] as TrmnlInstallation | undefined;
    }

    async findLatestLoosePending(): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query(`
            SELECT * FROM "TrmnlInstallation" 
            WHERE uuid IS NULL AND plugin_setting_id IS NULL 
            ORDER BY created_at DESC 
            LIMIT 1
        `);
        return rows[0] as TrmnlInstallation | undefined;
    }

    async findRecentLoosePending(maxAgeMs: number = 15 * 60 * 1000): Promise<TrmnlInstallation[]> {
        const { rows } = await pool.query(`
            SELECT * FROM "TrmnlInstallation"
            WHERE uuid IS NULL
              AND plugin_setting_id IS NULL
              AND created_at >= NOW() - ($1 * interval '1 millisecond')
            ORDER BY created_at DESC, id DESC
        `, [maxAgeMs]);
        return rows as TrmnlInstallation[];
    }

    // === Commands (Write/Mutate Operations) ===
    async create(
        siteId: string,
        uuid: string | null = null,
        pluginSettingId: number | null = null,
        json: unknown = null,
        accessToken: string | null = null,
        installedByUserId: string | null = null,
        options?: { allowedExistingSiteIds?: string[] | null; pluginSettingIdVerified?: boolean }
    ): Promise<number | null> {
        const allowedExistingSiteIds = options?.allowedExistingSiteIds ?? null;
        const pluginSettingIdVerified = options?.pluginSettingIdVerified ?? false;
        if (uuid && allowedExistingSiteIds !== null) {
            const params = [siteId, uuid, pluginSettingId, json, accessToken, installedByUserId, allowedExistingSiteIds];
            const query = `
                INSERT INTO "TrmnlInstallation" (site_id, uuid, plugin_setting_id, json, access_token, installed_by_user_id)
                VALUES ($1, $2, $3, $4, $5, $6)
                ON CONFLICT(uuid) DO UPDATE SET 
                    site_id = EXCLUDED.site_id,
                    plugin_setting_id = COALESCE(EXCLUDED.plugin_setting_id, "TrmnlInstallation".plugin_setting_id),
                    json = COALESCE(EXCLUDED.json, "TrmnlInstallation".json),
                    access_token = COALESCE(EXCLUDED.access_token, "TrmnlInstallation".access_token),
                    installed_by_user_id = COALESCE(EXCLUDED.installed_by_user_id, "TrmnlInstallation".installed_by_user_id)
                WHERE "TrmnlInstallation".site_id = ANY($7::text[])
                RETURNING id
            `;
            const { rows } = await pool.query(query, params);
            return (rows[0]?.id as number | undefined) ?? null;
        }

        if (!uuid && pluginSettingIdVerified) {
            const params = [siteId, null, pluginSettingId, json, accessToken, installedByUserId, true];
            const { rows } = await pool.query(`
                INSERT INTO "TrmnlInstallation" (site_id, uuid, plugin_setting_id, json, access_token, installed_by_user_id, plugin_setting_id_verified)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                RETURNING id
            `, params);
            return rows[0].id;
        }

        const params = [siteId, uuid || null, pluginSettingId, json, accessToken, installedByUserId];
        const query = uuid ? `
            INSERT INTO "TrmnlInstallation" (site_id, uuid, plugin_setting_id, json, access_token, installed_by_user_id)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT(uuid) DO UPDATE SET 
                site_id = EXCLUDED.site_id,
                plugin_setting_id = COALESCE(EXCLUDED.plugin_setting_id, "TrmnlInstallation".plugin_setting_id),
                json = COALESCE(EXCLUDED.json, "TrmnlInstallation".json),
                access_token = COALESCE(EXCLUDED.access_token, "TrmnlInstallation".access_token),
                installed_by_user_id = COALESCE(EXCLUDED.installed_by_user_id, "TrmnlInstallation".installed_by_user_id)
            RETURNING id
        ` : `
            INSERT INTO "TrmnlInstallation" (site_id, uuid, plugin_setting_id, json, access_token, installed_by_user_id)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id
        `;
        const { rows } = await pool.query(query, params);
        return rows[0].id;
    }

    async upsertSettings(uuid: string, siteId: string, json: unknown, pluginSettingId: number | null): Promise<number> {
        const query = `
            INSERT INTO "TrmnlInstallation" (uuid, site_id, json, plugin_setting_id)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT(uuid) DO UPDATE SET 
                site_id = EXCLUDED.site_id,
                json = EXCLUDED.json,
                plugin_setting_id = COALESCE(EXCLUDED.plugin_setting_id, "TrmnlInstallation".plugin_setting_id)
            RETURNING id
        `;
        const { rows } = await pool.query(query, [uuid, siteId, json, pluginSettingId]);
        return rows[0].id;
    }

    async updatePluginId(uuid: string, pluginSettingId: number): Promise<void> {
        await pool.query(
            'UPDATE "TrmnlInstallation" SET plugin_setting_id = $1 WHERE uuid = $2',
            [pluginSettingId, uuid]
        );
    }

    async updateWebhookMetadata(
        id: number,
        uuid: string,
        expectedSiteId: string,
        pluginSettingId: number,
        json: unknown
    ): Promise<boolean> {
        const { rows } = await pool.query(`
            UPDATE "TrmnlInstallation"
            SET plugin_setting_id = COALESCE($4, plugin_setting_id),
                json = $5
            WHERE id = $1
              AND uuid = $2
              AND site_id = $3
            RETURNING id
        `, [id, uuid, expectedSiteId, pluginSettingId, json]);
        return rows.length === 1;
    }

    async updateJson(id: number, json: unknown): Promise<void> {
        await pool.query(
            'UPDATE "TrmnlInstallation" SET json = $1 WHERE id = $2',
            [json, id]
        );
    }

    async updateCarouselIndex(id: number, carouselIndex: number): Promise<void> {
        await pool.query(
            'UPDATE "TrmnlInstallation" SET json = jsonb_set(COALESCE(json, \'{}\'::jsonb), \'{carousel_index}\', to_jsonb($1::int), true) WHERE id = $2',
            [carouselIndex, id]
        );
    }

    async claimPendingById(
        id: number,
        uuid: string,
        pluginSettingId: number,
        json: unknown,
        loose?: LoosePendingClaim,
    ): Promise<boolean> {
        // Match again at write time in case setup inserted another candidate
        // or the originally authenticated row expired after the lookup.
        const looseMatch = loose ? `
              AND plugin_setting_id IS NULL
              AND access_token = $5
              AND created_at > NOW() - ($6 * interval '1 millisecond')
              AND NOT EXISTS (
                  SELECT 1 FROM "TrmnlInstallation" other
                  WHERE other.id <> $4
                    AND other.uuid IS NULL
                    AND other.plugin_setting_id IS NULL
                    AND other.access_token = $5
                    AND other.created_at > NOW() - ($6 * interval '1 millisecond')
              )` : '';
        const params = [uuid, pluginSettingId, json, id];
        if (loose) params.push(loose.accessToken, loose.maxAgeMs);
        const { rows } = await pool.query(`
            UPDATE "TrmnlInstallation"
            SET uuid = $1, plugin_setting_id = $2, json = $3
            WHERE id = $4
              AND uuid IS NULL
              AND (plugin_setting_id IS NULL OR plugin_setting_id = $2)${looseMatch}
            RETURNING id
        `, params);
        return rows.length === 1;
    }

    async claimPending(pluginSettingId: number, uuid: string, json: unknown): Promise<void> {
        await pool.query(`
            UPDATE "TrmnlInstallation"
            SET uuid = $1, json = $2
            WHERE plugin_setting_id = $3 AND uuid IS NULL
        `, [uuid, json, pluginSettingId]);
    }

    async delete(uuid: string): Promise<void> {
        await pool.query('DELETE FROM "TrmnlInstallation" WHERE uuid = $1', [uuid]);
    }
}
