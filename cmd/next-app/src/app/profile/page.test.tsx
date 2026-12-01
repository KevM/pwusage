import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    reauth: vi.fn(),
    logSessionRejection: vi.fn(),
    redirect: vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); }),
}));

vi.mock('@/lib/reauth', () => ({ resolveReauthReason: m.reauth }));
vi.mock('@/lib/observability', () => ({
    observePage: <A extends unknown[], R>(_route: string, handler: (...args: A) => Promise<R>) => handler,
    logSessionRejection: m.logSessionRejection,
}));
vi.mock('next/navigation', () => ({ redirect: m.redirect }));

import { SignInRequired } from '@/components/auth/SignInRequired';
import ProfilePage from './page';

describe('/profile sign-in', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('shows the sign-in screen for a reason, without redirecting', async () => {
        m.reauth.mockResolvedValue('signed-out');
        const tree = await ProfilePage();
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'signed-out', callbackPath: '/profile' } });
        expect(m.redirect).not.toHaveBeenCalled();
    });

    it('logs a missing-cookie rejection when the viewer is signed out', async () => {
        m.reauth.mockResolvedValue('signed-out');
        await ProfilePage();
        expect(m.logSessionRejection).toHaveBeenCalledWith('missing-cookie');
    });
});
