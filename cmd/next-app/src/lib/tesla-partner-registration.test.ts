import { describe, expect, it, vi } from 'vitest';
import { EU_FLEET_BASE_URL } from './tesla-region';
import { checkPartnerRegistration, fetchPartnerToken, registerPartner } from './tesla-partner-registration';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Tesla partner registration', () => {
    it('asks fleet-auth for a client-credentials token scoped to the region host', async () => {
        const fetchFn = vi.fn().mockResolvedValue(json(200, { access_token: 'partner-token' }));
        expect(await fetchPartnerToken({ clientId: 'id', clientSecret: 'secret', baseUrl: EU_FLEET_BASE_URL }, fetchFn)).toBe('partner-token');
        const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token');
        const body = new URLSearchParams(String(init.body));
        expect(Object.fromEntries(body)).toEqual({
            grant_type: 'client_credentials', client_id: 'id', client_secret: 'secret',
            audience: EU_FLEET_BASE_URL,
        });
    });

    it('refuses a host outside the allowlist before sending the secret', async () => {
        const fetchFn = vi.fn();
        await expect(fetchPartnerToken({ clientId: 'id', clientSecret: 'secret', baseUrl: 'https://evil.example' }, fetchFn))
            .rejects.toThrow('Unknown Fleet API host');
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it('fails without echoing the token response body', async () => {
        const fetchFn = vi.fn().mockResolvedValue(json(401, { error: 'invalid_client', secret: 'leak' }));
        await expect(fetchPartnerToken({ clientId: 'id', clientSecret: 'secret', baseUrl: EU_FLEET_BASE_URL }, fetchFn))
            .rejects.toThrow(/^Partner token request failed: 401$/);
    });

    it('reports a registered domain from the public key lookup, and 404 as unregistered', async () => {
        const fetchFn = vi.fn()
            .mockResolvedValueOnce(json(200, { response: { public_key: '04abcd' } }))
            .mockResolvedValueOnce(json(404, { error: 'not found' }))
            .mockResolvedValueOnce(json(412, { error: 'unregistered' }));
        const at = { baseUrl: EU_FLEET_BASE_URL, token: 'partner-token', domain: 'app.example.com' };
        expect(await checkPartnerRegistration(at, fetchFn)).toEqual({ registered: true, status: 200, publicKey: '04abcd' });
        expect(await checkPartnerRegistration(at, fetchFn)).toEqual({ registered: false, status: 404 });
        expect(await checkPartnerRegistration(at, fetchFn)).toEqual({ registered: false, status: 412 });
        const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${EU_FLEET_BASE_URL}/api/1/partner_accounts/public_key?domain=app.example.com`);
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer partner-token');
    });

    it('registers the domain on the region host', async () => {
        const fetchFn = vi.fn().mockResolvedValue(json(200, { response: { domain: 'app.example.com' } }));
        expect(await registerPartner({ baseUrl: EU_FLEET_BASE_URL, token: 'partner-token', domain: 'app.example.com' }, fetchFn))
            .toEqual({ status: 200 });
        const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${EU_FLEET_BASE_URL}/api/1/partner_accounts`);
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({ domain: 'app.example.com' });
    });

    it('rejects a domain with a scheme or path', async () => {
        await expect(registerPartner({ baseUrl: EU_FLEET_BASE_URL, token: 't', domain: 'https://app.example.com/x' }, vi.fn()))
            .rejects.toThrow('Invalid domain');
    });
});
