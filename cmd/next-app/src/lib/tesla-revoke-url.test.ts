import { afterEach, describe, expect, it, vi } from 'vitest';
import { teslaRevokeConsentUrl } from './tesla-revoke-url';

describe('teslaRevokeConsentUrl', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('uses the connected app and returns to the account page', () => {
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.com/');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_CLIENT_ID', 'grid-id');
        const url = new URL(teslaRevokeConsentUrl('tesla:gridsquirrel', '/account')!);
        expect(url.origin + url.pathname).toBe('https://auth.tesla.com/user/revoke/consent');
        expect(url.searchParams.get('revoke_client_id')).toBe('grid-id');
        expect(url.searchParams.get('back_url')).toBe('https://example.com/account');
    });

    it('omits the link when that app has no client ID', () => {
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_CLIENT_ID', '');
        vi.stubEnv('DEV_TESLA_CLIENT_ID', 'legacy-id');
        expect(teslaRevokeConsentUrl('tesla:gridsquirrel', '/account')).toBeNull();
    });
});
