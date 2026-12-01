import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SignInRequired } from '@/components/auth/SignInRequired';

const m = vi.hoisted(() => ({
    reauth: vi.fn(),
    verifyAccess: vi.fn(),
    getSite: vi.fn(),
}));

vi.mock('@/lib/reauth', () => ({ resolveReauthReason: m.reauth }));
vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: m.verifyAccess, getCurrentUser: async () => ({ id: 'u1' }) }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = m.getSite; } }));
vi.mock('@/lib/energy-repo-factory', () => ({ createEnergyRepo: () => ({ getUsageByTOU: async () => [] }) }));
vi.mock('@/lib/billing-availability', () => ({ readBillingAvailability: async () => ({ status: 'complete', value: [] }) }));
vi.mock('@/components/BillSummary', () => ({ BillSummary: () => null }));
vi.mock('@/components/BillDateNav', () => ({ BillDateNav: () => null }));
vi.mock('@/components/DataSyncer', () => ({ DataSyncer: () => null }));

import UsagePage from './page';

const props = (searchParams: Record<string, string>) => ({
    params: Promise.resolve({ id: 'abc' }),
    searchParams: Promise.resolve(searchParams),
});

describe('/site/[id]/usage sign-in', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        m.reauth.mockResolvedValue(null);
        m.verifyAccess.mockResolvedValue(true);
        m.getSite.mockResolvedValue({ id: 'abc', name: 'Home', timezone: 'UTC', billing_start_day: 1, json: null });
    });

    it.each(['signed-out', 'session-expired', 'tesla-reconnect'] as const)('shows the %s sign-in screen with the query kept in the callback', async (reason) => {
        m.reauth.mockResolvedValue(reason);
        const tree = await UsagePage(props({ date: '2026-11-01' }));
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason, callbackPath: '/site/abc/usage?date=2026-11-01' } });
        expect(m.verifyAccess).not.toHaveBeenCalled();
    });

    it('renders Access denied for a signed-in viewer without site access', async () => {
        m.verifyAccess.mockResolvedValue(false);
        const html = renderToStaticMarkup(await UsagePage(props({})));
        expect(html).toContain('not authorized for this site');
        expect(html).not.toContain('Sign in with Tesla');
    });
});
