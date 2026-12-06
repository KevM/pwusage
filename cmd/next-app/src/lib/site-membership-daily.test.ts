import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    query: vi.fn(),
    client: vi.fn(),
    sync: vi.fn(),
    logEvent: vi.fn(),
}));
vi.mock('./db', () => ({ pool: { query: h.query } }));
vi.mock('./site-membership-flag', () => ({ siteMembershipEnabled: () => true }));
vi.mock('./tesla-client-factory', () => ({ createTeslaClientForUser: h.client }));
vi.mock('./site-membership-service', () => ({ SiteMembershipService: class { syncLogin = h.sync; } }));
vi.mock('./importer', () => ({ Importer: class {} }));
vi.mock('./site-repo', () => ({ SiteRepo: class { purgeOrphanedSites = async () => []; } }));
vi.mock('./observability', async (importOriginal) => ({
    ...await importOriginal<typeof import('./observability')>(), logEvent: h.logEvent,
}));

import { reconcileDueMemberships } from './site-membership-daily';
import { TeslaApiError } from './tesla-client';
import { accountFingerprint } from './observability';

const farFuture = () => Date.now() + 10 * 60_000;
const warnings = () => h.logEvent.mock.calls.filter(call => call[1] === 'site.member.reconcile-failed').map(call => call[2]);

describe('reconcileDueMemberships failure logging', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        h.query.mockImplementation(async (sql: string) => (
            sql.includes('FROM "User"') && sql.includes('memberships_checked_at') ? { rows: [{ id: 'user-1' }] } : { rows: [] }
        ));
    });

    it('records the Tesla status and the failing step, never the message', async () => {
        h.client.mockResolvedValue({
            getProducts: vi.fn().mockRejectedValue(new TeslaApiError('Tesla API Error: 404 body with refresh_token=secret', 404)),
        });

        const result = await reconcileDueMemberships(farFuture());

        expect(result.failed).toBe(1);
        expect(h.sync).not.toHaveBeenCalled();
        expect(warnings()).toEqual([{
            accountId: accountFingerprint('user-1'), phase: 'products', errorName: 'TeslaApiError', errorStatus: 404,
        }]);
        expect(JSON.stringify(warnings())).not.toContain('secret');
    });

    it('names the membership writes when Tesla listed products but the sync failed', async () => {
        h.client.mockResolvedValue({ getProducts: vi.fn().mockResolvedValue([]) });
        h.sync.mockRejectedValue(new Error('Site membership changed during login'));

        await reconcileDueMemberships(farFuture());

        expect(warnings()).toEqual([{ accountId: accountFingerprint('user-1'), phase: 'sync', errorName: 'Error' }]);
    });
});
