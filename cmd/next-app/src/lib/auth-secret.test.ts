import { afterEach, expect, it, vi } from 'vitest';
import { signSiteToken, verifySiteToken } from './auth-jwt';
import { createOAuthCsrfToken, verifyOAuthCsrfToken } from './oauth/csrf';
import { hashChallengeSecret } from './accounts/email-challenge-secrets';

const request = { clientId: 'c', redirectUri: 'r', codeChallenge: 'x', resource: 'r', scope: 's' };
afterEach(() => vi.unstubAllEnvs());

it.each([undefined, '', '   ', 'default-dev-secret-do-not-use-in-prod'])('refuses an unset or placeholder key in development (%s)', value => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('AUTH_SECRET', value);
    expect(() => signSiteToken([])).toThrow('AUTH_SECRET');
    expect(() => createOAuthCsrfToken('user', request)).toThrow('AUTH_SECRET');
    expect(() => hashChallengeSecret('challenge', 'code')).toThrow('AUTH_SECRET');
});

it('isolates sessions, consent forms and email challenges between keys', async () => {
    vi.stubEnv('AUTH_SECRET', 'a'.repeat(64));
    const session = signSiteToken(['site']);
    const csrf = createOAuthCsrfToken('user', request);
    const digest = hashChallengeSecret('challenge', 'code');
    expect(await verifySiteToken(session)).toBeTruthy();
    expect(await verifyOAuthCsrfToken(csrf, 'user', request)).toBe(true);
    vi.stubEnv('AUTH_SECRET', 'b'.repeat(64));
    expect(await verifySiteToken(session)).toBeNull();
    expect(await verifyOAuthCsrfToken(csrf, 'user', request)).toBe(false);
    expect(hashChallengeSecret('challenge', 'code')).not.toBe(digest);
});
