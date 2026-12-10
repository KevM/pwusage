import { afterEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync, verify } from 'node:crypto';
import {
    appleMapsAuthToken,
    appleMapsCredentialsFromEnv,
    AppleMapsError,
    createAppleMapsClient,
    createAppleMapsTripRouter,
    resetAppleMapsTokenCache,
    type AppleMapsCredentials,
} from './apple-maps-client';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const CREDENTIALS: AppleMapsCredentials = { teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: PEM };
const HOME = { latitude: 37.4419, longitude: -122.143 };

interface Call { url: URL; authorization: string | null }

function fakeFetch(routes: (url: URL, call: number) => Response | Promise<Response>) {
    const calls: Call[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        calls.push({ url, authorization: new Headers(init?.headers).get('authorization') });
        return routes(url, calls.length);
    }) as typeof fetch;
    return { fetchImpl, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const tokenResponse = (token = 'access-1') => json({ accessToken: token, expiresInSeconds: 1800 });

afterEach(() => resetAppleMapsTokenCache());

describe('Apple Maps credentials and auth token', () => {
    it('reads complete credentials from env, unescaping a one-line PEM', () => {
        const env = { APPLE_MAPS_TEAM_ID: 'TEAM123456', APPLE_MAPS_KEY_ID: 'KEY1234567', APPLE_MAPS_PRIVATE_KEY: PEM.replace(/\n/g, '\\n') };
        expect(appleMapsCredentialsFromEnv(env)?.privateKey.trim()).toBe(PEM.trim());
        expect(appleMapsCredentialsFromEnv({ ...env, APPLE_MAPS_KEY_ID: '' })).toBeNull();
        expect(appleMapsCredentialsFromEnv({ ...env, APPLE_MAPS_TEAM_ID: 'short' })).toBeNull();
    });

    it('signs a verifiable ES256 JWT with the Maps claims', () => {
        const token = appleMapsAuthToken(CREDENTIALS, Date.UTC(2026, 11, 7) );
        const [header, claims, signature] = token.split('.');
        expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567', typ: 'JWT' });
        const payload = JSON.parse(Buffer.from(claims, 'base64url').toString());
        expect(payload).toMatchObject({ iss: 'TEAM123456', scope: 'server_api' });
        expect(payload.exp - payload.iat).toBe(3600);
        expect(verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true);
    });

    it('reports an unusable key without echoing it', () => {
        try {
            appleMapsAuthToken({ ...CREDENTIALS, privateKey: 'not a key' });
            expect.unreachable();
        } catch (error) {
            expect(error).toBeInstanceOf(AppleMapsError);
            expect((error as AppleMapsError).code).toBe('key_invalid');
            expect((error as Error).message).not.toContain('not a key');
        }
    });
});

describe('createAppleMapsClient', () => {
    it('exchanges the auth token once, then geocodes near home', async () => {
        const { fetchImpl, calls } = fakeFetch(url => {
            if (url.pathname === '/v1/token') return tokenResponse();
            return json({ results: [{ coordinate: { latitude: 37.39, longitude: -122.08 }, name: 'Costco' }] });
        });
        const client = createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl });
        expect(await client.geocode('Costco', HOME)).toEqual({ latitude: 37.39, longitude: -122.08 });
        expect(await client.geocode('YMCA', HOME)).toEqual({ latitude: 37.39, longitude: -122.08 });
        expect(calls.map(c => c.url.pathname)).toEqual(['/v1/token', '/v1/geocode', '/v1/geocode']);
        expect(calls[0].authorization).toMatch(/^Bearer ey/);
        expect(calls[1].authorization).toBe('Bearer access-1');
        expect(calls[1].url.searchParams.get('q')).toBe('Costco');
        expect(calls[1].url.searchParams.get('searchLocation')).toBe('37.441900,-122.143000');
    });

    it('returns null when nothing matches', async () => {
        const { fetchImpl } = fakeFetch(url => (url.pathname === '/v1/token' ? tokenResponse() : json({ results: [] })));
        expect(await createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl }).geocode('zzzz')).toBeNull();
    });

    it('retries with the street address tail when a venue-prefixed multi-line location has no direct match', async () => {
        const { fetchImpl, calls } = fakeFetch(url => {
            if (url.pathname === '/v1/token') return tokenResponse();
            const q = url.searchParams.get('q');
            if (q === '123 Main St, Austin, TX 78701') {
                return json({ results: [{ coordinate: { latitude: 30.2672, longitude: -97.7431 } }] });
            }
            return json({ results: [] });
        });
        const client = createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl });
        expect(await client.geocode('My Dentist\n123 Main St\nAustin, TX 78701', HOME))
            .toEqual({ latitude: 30.2672, longitude: -97.7431 });
        expect(calls.filter(c => c.url.pathname === '/v1/geocode').map(c => c.url.searchParams.get('q'))).toEqual([
            'My Dentist, 123 Main St, Austin, TX 78701',
            '123 Main St, Austin, TX 78701',
        ]);
    });

    it('refreshes the access token once on 401, and after it expires', async () => {
        let now = Date.UTC(2026, 11, 7);
        let tokens = 0;
        const { fetchImpl, calls } = fakeFetch((url) => {
            if (url.pathname === '/v1/token') return tokenResponse(`access-${++tokens}`);
            return calls[calls.length - 1].authorization === 'Bearer access-1' ? json({}, 401) : json({ results: [] });
        });
        const client = createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl, now: () => now });
        await client.geocode('a');
        expect(calls.map(c => [c.url.pathname, c.authorization?.slice(0, 15)])).toEqual([
            ['/v1/token', expect.stringMatching(/^Bearer ey/)],
            ['/v1/geocode', 'Bearer access-1'],
            ['/v1/token', expect.stringMatching(/^Bearer ey/)],
            ['/v1/geocode', 'Bearer access-2'],
        ]);
        now += 30 * 60_000;
        await client.geocode('b');
        expect(calls.at(-2)?.url.pathname).toBe('/v1/token');
    });

    it('maps daily-limit and auth failures to typed errors', async () => {
        const limited = fakeFetch(url => (url.pathname === '/v1/token' ? tokenResponse() : json({}, 429)));
        await expect(createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl: limited.fetchImpl }).geocode('a'))
            .rejects.toMatchObject({ code: 'rate_limited' });
        resetAppleMapsTokenCache();
        const denied = fakeFetch(() => json({}, 401));
        await expect(createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl: denied.fetchImpl }).geocode('a'))
            .rejects.toMatchObject({ code: 'auth_failed' });
    });

    it('reads driving legs from /v1/etas, batching 10 destinations per call', async () => {
        const destinations = Array.from({ length: 12 }, (_, n) => ({ latitude: 37 + n / 100, longitude: -122 }));
        const { fetchImpl, calls } = fakeFetch(url => {
            if (url.pathname === '/v1/token') return tokenResponse();
            const asked = url.searchParams.get('destinations')!.split('|');
            // Reverse the order to prove legs are matched by the echoed destination.
            return json({
                etas: asked.map(text => {
                    const [latitude, longitude] = text.split(',').map(Number);
                    return { destination: { latitude, longitude }, transportType: 'AUTOMOBILE', distanceMeters: Math.round(latitude * 1000), expectedTravelTimeSeconds: 600 };
                }).reverse(),
            });
        });
        const legs = await createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl }).etas(HOME, destinations);
        expect(legs).toHaveLength(12);
        expect(legs[0]).toEqual({ distanceMeters: 37000, durationSeconds: 600 });
        expect(legs[11]).toEqual({ distanceMeters: 37110, durationSeconds: 600 });
        const etaCalls = calls.filter(c => c.url.pathname === '/v1/etas');
        expect(etaCalls).toHaveLength(2);
        expect(etaCalls[0].url.searchParams.get('transportType')).toBe('Automobile');
    });
    it('leaves a leg unknown when Apple drops a destination and the echoed points do not match exactly', async () => {
        const destinations = [0, 1, 2].map(n => ({ latitude: 37 + n / 10, longitude: -122 }));
        const { fetchImpl } = fakeFetch(url => {
            if (url.pathname === '/v1/token') return tokenResponse();
            // The middle destination is unroutable; the others come back snapped to a nearby road.
            return json({
                etas: [
                    { destination: { latitude: 37.00001, longitude: -122 }, distanceMeters: 1000, expectedTravelTimeSeconds: 60 },
                    { destination: { latitude: 37.20001, longitude: -122 }, distanceMeters: 3000, expectedTravelTimeSeconds: 180 },
                ],
            });
        });
        const legs = await createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl }).etas(HOME, destinations);
        expect(legs).toEqual([null, null, null]);
    });

    it('falls back to position when every destination comes back, snapped', async () => {
        const destinations = [0, 1].map(n => ({ latitude: 37 + n / 10, longitude: -122 }));
        const { fetchImpl } = fakeFetch(url => {
            if (url.pathname === '/v1/token') return tokenResponse();
            return json({
                etas: [
                    { destination: { latitude: 37.00001, longitude: -122 }, distanceMeters: 1000, expectedTravelTimeSeconds: 60 },
                    { destination: { latitude: 37.10001, longitude: -122 }, distanceMeters: 2000, expectedTravelTimeSeconds: 120 },
                ],
            });
        });
        const legs = await createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl }).etas(HOME, destinations);
        expect(legs).toEqual([{ distanceMeters: 1000, durationSeconds: 60 }, { distanceMeters: 2000, durationSeconds: 120 }]);
    });
});

describe('createAppleMapsTripRouter', () => {
    it('memoizes geocodes and legs for one sync', async () => {
        const { fetchImpl, calls } = fakeFetch(url => {
            if (url.pathname === '/v1/token') return tokenResponse();
            if (url.pathname === '/v1/geocode') return json({ results: [{ coordinate: { latitude: 37.4, longitude: -122.1 } }] });
            return json({ etas: [{ distanceMeters: 5000, expectedTravelTimeSeconds: 420 }] });
        });
        const router = createAppleMapsTripRouter(createAppleMapsClient({ credentials: CREDENTIALS, fetchImpl }), HOME);
        const place = await router.locate('Costco');
        await router.locate(' costco ');
        await router.leg(HOME, place!);
        expect(await router.leg(HOME, place!)).toEqual({ distanceMeters: 5000, durationSeconds: 420 });
        expect(calls.map(c => c.url.pathname)).toEqual(['/v1/token', '/v1/geocode', '/v1/etas']);
    });

});
