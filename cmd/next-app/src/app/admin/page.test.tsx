import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    reauth: vi.fn(),
    isUserAdmin: vi.fn(),
    redirect: vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); }),
}));

vi.mock('@/lib/reauth', () => ({ resolveReauthReason: m.reauth }));
vi.mock('@/lib/auth-checks', () => ({ isUserAdmin: m.isUserAdmin }));
vi.mock('next/navigation', () => ({ redirect: m.redirect }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getAllUsers = async () => []; } }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getHistoryOverview = async () => []; } }));
vi.mock('./AdminDashboard', () => ({ AdminDashboard: () => null }));

import { SignInRequired } from '@/components/auth/SignInRequired';
import AdminPage from './page';

describe('/admin sign-in', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        m.reauth.mockResolvedValue(null);
        m.isUserAdmin.mockResolvedValue(true);
    });

    it('shows the sign-in screen before the admin check', async () => {
        m.reauth.mockResolvedValue('session-expired');
        const tree = await AdminPage();
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'session-expired', callbackPath: '/admin' } });
        expect(m.isUserAdmin).not.toHaveBeenCalled();
        expect(m.redirect).not.toHaveBeenCalled();
    });

    it('still sends a signed-in non-admin away from the dashboard', async () => {
        m.isUserAdmin.mockResolvedValue(false);
        await expect(AdminPage()).rejects.toThrow('REDIRECT:/');
    });
});
