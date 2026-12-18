import { describe, expect, it } from 'vitest';
import nextConfig from './next.config';

describe('next.config redirects', () => {
    it('sends the retired /profile page to /account for good', async () => {
        const redirects = await nextConfig.redirects!();
        expect(redirects).toContainEqual({ source: '/profile', destination: '/account', permanent: true });
    });
});
