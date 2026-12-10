import { createPrivateKey, type KeyObject } from 'node:crypto';
import { signEs256Jwt } from '../es256-jwt';
import type { DrivingLeg, LatLng, TripRouter } from './trip-chainer';

// Server-only Apple Maps Server API client (geocode + driving ETAs). A signed ES256 auth token is
// exchanged at /v1/token for a short-lived access token, cached per instance.
//
// Apple Attachment 6: nothing this client returns may be persisted. Coordinates, place payloads and
// routes stay in memory for one calendar sync; callers store only derived trip distance and kWh.
// Never log queries or coordinates: a calendar location can be a home address.

export const APPLE_MAPS_ORIGIN = 'https://maps-api.apple.com';
export const APPLE_MAPS_TIMEOUT_MS = 5_000;
/** /v1/etas accepts at most 10 destinations per request. */
export const APPLE_MAPS_MAX_ETA_DESTINATIONS = 10;
const AUTH_TOKEN_TTL_S = 60 * 60;
// Refresh the access token a minute before Apple says it expires.
const ACCESS_TOKEN_MARGIN_MS = 60_000;

export interface AppleMapsCredentials {
    teamId: string;
    keyId: string;
    privateKey: string;
}

/** From APPLE_MAPS_TEAM_ID, APPLE_MAPS_KEY_ID and APPLE_MAPS_PRIVATE_KEY (.p8 PEM); null unless complete. */
export function appleMapsCredentialsFromEnv(
    env: Readonly<Record<string, string | undefined>> = process.env,
): AppleMapsCredentials | null {
    const teamId = env.APPLE_MAPS_TEAM_ID?.trim();
    const keyId = env.APPLE_MAPS_KEY_ID?.trim();
    const privateKey = env.APPLE_MAPS_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
    if (!teamId || !keyId || !privateKey) return null;
    if (!/^[A-Z0-9]{10}$/.test(teamId) || !/^[A-Z0-9]{10}$/.test(keyId)) return null;
    return { teamId, keyId, privateKey: `${privateKey}\n` };
}

export type AppleMapsErrorCode = 'key_invalid' | 'auth_failed' | 'rate_limited' | 'http_error' | 'timeout' | 'bad_response';

export class AppleMapsError extends Error {
    constructor(readonly code: AppleMapsErrorCode, message: string, readonly httpStatus?: number) {
        super(message);
        this.name = 'AppleMapsError';
    }
}

const signingKeys = new Map<string, KeyObject>();
let cachedAccess: { cacheKey: string; token: string; expiresAtMs: number } | null = null;

export function resetAppleMapsTokenCache(): void {
    cachedAccess = null;
    signingKeys.clear();
}

function signingKeyFor(credentials: AppleMapsCredentials): KeyObject {
    const cacheKey = `${credentials.teamId}:${credentials.keyId}:${credentials.privateKey}`;
    let key = signingKeys.get(cacheKey);
    if (!key) {
        key = createPrivateKey(credentials.privateKey);
        signingKeys.clear();
        signingKeys.set(cacheKey, key);
    }
    return key;
}

/** The ES256 "maps auth token" exchanged at /v1/token. */
export function appleMapsAuthToken(credentials: AppleMapsCredentials, nowMs = Date.now()): string {
    try {
        const key = signingKeyFor(credentials);
        const iat = Math.floor(nowMs / 1000);
        return signEs256Jwt(
            { kid: credentials.keyId, typ: 'JWT' },
            { iss: credentials.teamId, iat, exp: iat + AUTH_TOKEN_TTL_S, scope: 'server_api' },
            key,
        );
    } catch {
        throw new AppleMapsError('key_invalid', 'Apple Maps signing key unusable');
    }
}

const MAPKIT_JS_TOKEN_TTL_S = 30 * 60;

/** Short-lived ES256 JWT for MapKit JS on the web client (never contains server_api scope). */
export function appleMapsJsToken(credentials: AppleMapsCredentials, origin?: string, nowMs = Date.now()): string {
    try {
        const key = signingKeyFor(credentials);
        const iat = Math.floor(nowMs / 1000);
        const claims: Record<string, string | number> = { iss: credentials.teamId, iat, exp: iat + MAPKIT_JS_TOKEN_TTL_S };
        if (origin) claims.origin = origin;
        return signEs256Jwt({ kid: credentials.keyId, typ: 'JWT' }, claims, key);
    } catch {
        throw new AppleMapsError('key_invalid', 'Apple Maps signing key unusable');
    }
}

export interface AppleMapsClient {
    /** Best match for a free-form place, biased toward `near`; null when nothing matches. */
    geocode(query: string, near?: LatLng): Promise<LatLng | null>;
    /** Driving distance and time from `origin` to each destination (null where Apple has no route). */
    etas(origin: LatLng, destinations: readonly LatLng[]): Promise<(DrivingLeg | null)[]>;
}

export interface AppleMapsClientOptions {
    credentials: AppleMapsCredentials;
    fetchImpl?: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
}

const coordinate = (point: LatLng) => `${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readLatLng(value: unknown): LatLng | null {
    if (!value || typeof value !== 'object') return null;
    const { latitude, longitude } = value as Record<string, unknown>;
    return isFiniteNumber(latitude) && isFiniteNumber(longitude) ? { latitude, longitude } : null;
}

export function createAppleMapsClient(options: AppleMapsClientOptions): AppleMapsClient {
    const fetchImpl = options.fetchImpl ?? fetch;
    const now = options.now ?? Date.now;
    const timeoutMs = options.timeoutMs ?? APPLE_MAPS_TIMEOUT_MS;
    const cacheKey = `${options.credentials.teamId}:${options.credentials.keyId}`;

    async function send(path: string, bearer: string): Promise<Response> {
        try {
            return await fetchImpl(`${APPLE_MAPS_ORIGIN}${path}`, {
                headers: { authorization: `Bearer ${bearer}` },
                signal: AbortSignal.timeout(timeoutMs),
                cache: 'no-store',
            });
        } catch (error) {
            if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
                throw new AppleMapsError('timeout', 'Apple Maps timed out');
            }
            throw new AppleMapsError('http_error', 'Apple Maps unreachable');
        }
    }

    async function accessToken(forceRefresh: boolean): Promise<string> {
        if (!forceRefresh && cachedAccess?.cacheKey === cacheKey && cachedAccess.expiresAtMs > now()) return cachedAccess.token;
        const response = await send('/v1/token', appleMapsAuthToken(options.credentials, now()));
        if (response.status === 401 || response.status === 403) throw new AppleMapsError('auth_failed', 'Apple Maps rejected the auth token', response.status);
        if (!response.ok) throw new AppleMapsError('http_error', `Apple Maps token request failed (${response.status})`, response.status);
        const body = await response.json().catch(() => null) as { accessToken?: unknown; expiresInSeconds?: unknown } | null;
        if (!body || typeof body.accessToken !== 'string' || !isFiniteNumber(body.expiresInSeconds)) {
            throw new AppleMapsError('bad_response', 'Apple Maps token response unreadable');
        }
        cachedAccess = {
            cacheKey,
            token: body.accessToken,
            expiresAtMs: now() + body.expiresInSeconds * 1000 - ACCESS_TOKEN_MARGIN_MS,
        };
        return body.accessToken;
    }

    /** GET with the access token; one retry with a fresh token on 401 (tokens can be revoked early). */
    async function getJson(path: string): Promise<unknown> {
        let response = await send(path, await accessToken(false));
        if (response.status === 401) response = await send(path, await accessToken(true));
        if (response.status === 429) throw new AppleMapsError('rate_limited', 'Apple Maps daily limit reached', 429);
        if (response.status === 401 || response.status === 403) throw new AppleMapsError('auth_failed', 'Apple Maps rejected the access token', response.status);
        if (!response.ok) throw new AppleMapsError('http_error', `Apple Maps request failed (${response.status})`, response.status);
        const body = await response.json().catch(() => null);
        if (!body || typeof body !== 'object') throw new AppleMapsError('bad_response', 'Apple Maps response unreadable');
        return body;
    }

    return {
        async geocode(query, near) {
            const cleaned = query
                .replace(/\s*\r?\n+\s*/g, ', ')
                .replace(/,\s*,+/g, ', ')
                .replace(/\s+/g, ' ')
                .trim();
            if (!cleaned) return null;
            const lookup = async (q: string): Promise<LatLng | null> => {
                const params = new URLSearchParams({ q, lang: 'en-US' });
                if (near) params.set('searchLocation', coordinate(near));
                const body = await getJson(`/v1/geocode?${params}`) as { results?: unknown };
                const first = Array.isArray(body.results)
                    ? body.results[0] as { coordinate?: unknown } | undefined
                    : undefined;
                return first ? readLatLng(first.coordinate) : null;
            };
            const direct = await lookup(cleaned);
            if (direct) return direct;
            // Apple/Google/Outlook calendars frequently prepend a custom place title before the
            // street address ("Dentist Office, 123 Main St, Austin, TX"). Retry with the address tail.
            const commaIdx = cleaned.indexOf(',');
            if (commaIdx > 0) {
                const addressTail = cleaned.slice(commaIdx + 1).trim();
                if (addressTail.length >= 5) {
                    return lookup(addressTail);
                }
            }
            return null;
        },

        async etas(origin, destinations) {
            const legs: (DrivingLeg | null)[] = [];
            for (let offset = 0; offset < destinations.length; offset += APPLE_MAPS_MAX_ETA_DESTINATIONS) {
                const batch = destinations.slice(offset, offset + APPLE_MAPS_MAX_ETA_DESTINATIONS);
                const params = new URLSearchParams({
                    origin: coordinate(origin),
                    destinations: batch.map(coordinate).join('|'),
                    transportType: 'Automobile',
                });
                const body = await getJson(`/v1/etas?${params}`) as { etas?: unknown };
                const etas = Array.isArray(body.etas) ? body.etas as Record<string, unknown>[] : [];
                // Position is only trustworthy when every destination came back: Apple may snap the
                // echoed point to a road, and drops unroutable destinations from the list.
                const positional = etas.length === batch.length;
                for (const [index, destination] of batch.entries()) {
                    const match = etas.find(eta => {
                        const echoed = readLatLng(eta.destination);
                        return echoed !== null && coordinate(echoed) === coordinate(destination);
                    }) ?? (positional ? etas[index] : undefined);
                    legs.push(match && isFiniteNumber(match.distanceMeters)
                        ? {
                            distanceMeters: match.distanceMeters,
                            durationSeconds: isFiniteNumber(match.expectedTravelTimeSeconds)
                                ? match.expectedTravelTimeSeconds
                                : isFiniteNumber(match.staticTravelTimeSeconds) ? match.staticTravelTimeSeconds : 0,
                        }
                        : null);
                }
            }
            return legs;
        },
    };
}

/**
 * A TripRouter over Apple Maps for one sync: geocodes biased toward home and memoizes results in
 * memory only, so a location or leg repeated across events costs one call. Discard it after the sync.
 */
export function createAppleMapsTripRouter(client: AppleMapsClient, home: LatLng): TripRouter {
    const places = new Map<string, Promise<LatLng | null>>();
    const legs = new Map<string, Promise<DrivingLeg | null>>();
    return {
        locate(location) {
            const key = location.trim().toLowerCase();
            let pending = places.get(key);
            if (!pending) {
                pending = client.geocode(location, home);
                places.set(key, pending);
            }
            return pending;
        },
        leg(from, to) {
            if (coordinate(from) === coordinate(to)) {
                return Promise.resolve({ distanceMeters: 0, durationSeconds: 0 });
            }
            const key = `${coordinate(from)}>${coordinate(to)}`;
            let pending = legs.get(key);
            if (!pending) {
                pending = client.etas(from, [to]).then(result => result[0] ?? null);
                legs.set(key, pending);
            }
            return pending;
        },
    };
}
