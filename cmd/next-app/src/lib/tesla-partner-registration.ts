import { normalizeFleetBaseUrl } from './tesla-region';

/**
 * One-time Fleet API partner registration, per regional host (scripts/register-tesla-partner.ts).
 * Tesla answers 412 "Unregistered account - first call the partner account register endpoint"
 * on a host where the application was never registered. See
 * https://developer.tesla.com/docs/fleet-api/endpoints/partner-endpoints.
 */

type FetchFn = typeof fetch;

const PARTNER_TOKEN_URL = 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token';
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function regionHost(baseUrl: string): string {
    const host = normalizeFleetBaseUrl(baseUrl);
    if (!host) throw new Error('Unknown Fleet API host');
    return host;
}

function checkedDomain(domain: string): string {
    if (!DOMAIN.test(domain)) throw new Error('Invalid domain');
    return domain.toLowerCase();
}

/** A partner token (client credentials) whose audience is the regional host. */
export async function fetchPartnerToken(
    o: { clientId: string; clientSecret: string; baseUrl: string }, fetchFn: FetchFn = fetch,
): Promise<string> {
    const audience = regionHost(o.baseUrl);
    const res = await fetchFn(PARTNER_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: o.clientId, client_secret: o.clientSecret, audience }).toString(),
    });
    // Never print the body: it can echo request details.
    if (!res.ok) throw new Error(`Partner token request failed: ${res.status}`);
    const body = await res.json() as { access_token?: unknown };
    if (typeof body.access_token !== 'string' || !body.access_token) throw new Error('Partner token response had no access_token');
    return body.access_token;
}

export type PartnerRegistrationCheck = { registered: true; status: number; publicKey: string } | { registered: false; status: number };

/** Whether `domain` is registered on the host: Tesla returns its public key only after registration. */
export async function checkPartnerRegistration(
    o: { baseUrl: string; token: string; domain: string }, fetchFn: FetchFn = fetch,
): Promise<PartnerRegistrationCheck> {
    const url = `${regionHost(o.baseUrl)}/api/1/partner_accounts/public_key?domain=${encodeURIComponent(checkedDomain(o.domain))}`;
    const res = await fetchFn(url, { headers: { authorization: `Bearer ${o.token}` } });
    if (!res.ok) return { registered: false, status: res.status };
    const body = await res.json() as { response?: { public_key?: unknown } };
    const publicKey = body.response?.public_key;
    return typeof publicKey === 'string' && publicKey
        ? { registered: true, status: res.status, publicKey }
        : { registered: false, status: res.status };
}

/** Registers `domain` on the host. Tesla fetches the key at /.well-known/appspecific/com.tesla.3p.public-key.pem. */
export async function registerPartner(
    o: { baseUrl: string; token: string; domain: string }, fetchFn: FetchFn = fetch,
): Promise<{ status: number }> {
    const domain = checkedDomain(o.domain);
    const res = await fetchFn(`${regionHost(o.baseUrl)}/api/1/partner_accounts`, {
        method: 'POST',
        headers: { authorization: `Bearer ${o.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ domain }),
    });
    return { status: res.status };
}
