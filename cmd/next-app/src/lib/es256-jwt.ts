import { sign, type KeyObject } from 'node:crypto';

// Compact ES256 JWT signing for Apple's token-based APIs (APNs provider tokens, Apple Maps
// Server API auth tokens). Key material never reaches a log or an error message.

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Signs `header.claims` with a P-256 key; `alg: 'ES256'` is set for the caller. Throws on an unusable key. */
export function signEs256Jwt(header: Record<string, string>, claims: Record<string, string | number>, key: KeyObject): string {
    const unsigned = `${base64url({ alg: 'ES256', ...header })}.${base64url(claims)}`;
    // JWS needs the raw r||s signature, not DER.
    const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
    return `${unsigned}.${signature.toString('base64url')}`;
}
