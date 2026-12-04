import { TrmnlInstallation } from './db';
import { TrmnlInstallationRepo, type LoosePendingClaim } from './trmnl-installation-repo';

export class TrmnlService {
    private dbRepo = new TrmnlInstallationRepo();

    async createInstallation(
        siteId: string,
        uuid: string | null = null,
        pluginSettingId: number | null = null,
        details: unknown = null,
        accessToken: string | null = null,
        installedByUserId: string | null = null,
        options?: { allowedExistingSiteIds?: string[] | null; pluginSettingIdVerified?: boolean }
    ): Promise<number | null> {
        return this.dbRepo.create(siteId, uuid, pluginSettingId, details, accessToken, installedByUserId, options);
    }

    async getInstallationById(id: number): Promise<TrmnlInstallation | undefined> {
        return this.dbRepo.findById(id);
    }

    async updateInstallation(uuid: string, pluginSettingId: number) {
        await this.dbRepo.updatePluginId(uuid, pluginSettingId);
    }

    async updateWebhookMetadata(
        id: number,
        uuid: string,
        expectedSiteId: string,
        pluginSettingId: number,
        json: unknown
    ): Promise<boolean> {
        return this.dbRepo.updateWebhookMetadata(id, uuid, expectedSiteId, pluginSettingId, json);
    }

    async getInstallationByUuid(uuid: string, options: { includeTokens?: boolean } = {}): Promise<TrmnlInstallation | undefined> {
        const installation = await this.dbRepo.findByUuid(uuid);

        if (installation && !options.includeTokens) {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { access_token: _at, refresh_token: _rt, ...safe } = installation;
            return safe as TrmnlInstallation;
        }

        return installation;
    }

    async getInstallationBySiteId(siteId: string, options: { includeTokens?: boolean } = {}): Promise<TrmnlInstallation | undefined> {
        const installation = await this.dbRepo.findBySiteId(siteId);

        if (installation && !options.includeTokens) {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { access_token: _at, refresh_token: _rt, ...safe } = installation;
            return safe as TrmnlInstallation;
        }

        return installation;
    }

    async getInstallationsBySiteId(siteId: string, options: { includeTokens?: boolean } = {}): Promise<TrmnlInstallation[]> {
        const installations = await this.dbRepo.findAllBySiteId(siteId);
        if (options.includeTokens) return installations;
        return installations.map(installation => {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { access_token: _at, refresh_token: _rt, ...safe } = installation;
            return safe as TrmnlInstallation;
        });
    }

    async deleteInstallation(uuid: string) {
        await this.dbRepo.delete(uuid);
    }

    async exchangeCodeForToken(code: string, clientId: string, clientSecret: string): Promise<{ access_token: string, user_uuid?: string, uuid?: string, user?: { uuid?: string } }> {
        const response = await fetch('https://trmnl.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                code,
                client_id: clientId,
                client_secret: clientSecret,
                grant_type: 'authorization_code'
            })
        });

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`Failed to exchange token: ${error}`);
        }

        const data = await response.json();
        return data;
    }

    async getInstallationByPendingPluginId(
        pluginSettingId: number,
        options?: { requireVerified?: boolean }
    ): Promise<TrmnlInstallation | undefined> {
        return this.dbRepo.findPendingByPluginId(pluginSettingId, options);
    }

    async getLatestLoosePendingInstallation(): Promise<TrmnlInstallation | undefined> {
        return this.dbRepo.findLatestLoosePending();
    }

    async getRecentLoosePendingInstallations(maxAgeMs: number = 15 * 60 * 1000): Promise<TrmnlInstallation[]> {
        return this.dbRepo.findRecentLoosePending(maxAgeMs);
    }

    async claimPendingInstallationById(
        id: number, uuid: string, pluginSettingId: number, json: unknown, loose?: LoosePendingClaim
    ): Promise<boolean> {
        return this.dbRepo.claimPendingById(id, uuid, pluginSettingId, json, loose);
    }

    async claimPendingInstallation(pluginSettingId: number, uuid: string, json: unknown) {
        await this.dbRepo.claimPending(pluginSettingId, uuid, json);
    }

    async fetchMe(accessToken: string): Promise<{ uuid: string }> {
        const response = await fetch('https://trmnl.com/api/me', {
            headers: { 'Authorization': `Bearer ${accessToken}` }
        });

        if (!response.ok) {
            const body = await response.text();
            throw new Error(`Failed to fetch user info from Trmnl: ${response.status} ${body}`);
        }

        return await response.json();
    }
}
