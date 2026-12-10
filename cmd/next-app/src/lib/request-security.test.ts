import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isCrossOriginRequest } from './request-security';
import { isSameOriginPost } from './oauth/csrf';

function requestWith(headers: Record<string, string> = {}): NextRequest {
    return new NextRequest('https://pwusage.test/api/site/s1/jobs', { method: 'POST', headers });
}

describe('isCrossOriginRequest', () => {
    it('allows native app requests that send no Origin', () => {
        expect(isCrossOriginRequest(requestWith())).toBe(false);
    });

    it('allows a same-origin Origin', () => {
        expect(isCrossOriginRequest(requestWith({ origin: 'https://pwusage.test' }))).toBe(false);
    });

    it('rejects a foreign Origin', () => {
        expect(isCrossOriginRequest(requestWith({ origin: 'https://evil.test' }))).toBe(true);
    });

    it('rejects an Origin that is not a URL', () => {
        expect(isCrossOriginRequest(requestWith({ origin: 'not a url' }))).toBe(true);
    });

    it('rejects a cross-site fetch with no Origin', () => {
        expect(isCrossOriginRequest(requestWith({ 'sec-fetch-site': 'cross-site' }))).toBe(true);
    });
});

// A dev server behind an HTTPS front (Tailscale Serve) sees its own address as
// localhost, so the browser's real Origin has to be named.
describe('DEV_PUBLIC_ORIGIN', () => {
    const publicOrigin = 'https://mac.example.ts.net';

    afterEach(() => vi.unstubAllEnvs());

    it('allows it outside production', () => {
        vi.stubEnv('DEV_PUBLIC_ORIGIN', `${publicOrigin}/`);
        expect(isCrossOriginRequest(requestWith({ origin: publicOrigin }))).toBe(false);
        expect(isSameOriginPost(requestWith({ origin: publicOrigin }))).toBe(true);
    });

    it('is ignored in production', () => {
        vi.stubEnv('DEV_PUBLIC_ORIGIN', publicOrigin);
        vi.stubEnv('NODE_ENV', 'production');
        expect(isCrossOriginRequest(requestWith({ origin: publicOrigin }))).toBe(true);
        expect(isSameOriginPost(requestWith({ origin: publicOrigin }))).toBe(false);
    });

    it('still rejects other origins', () => {
        vi.stubEnv('DEV_PUBLIC_ORIGIN', publicOrigin);
        expect(isCrossOriginRequest(requestWith({ origin: 'https://evil.test' }))).toBe(true);
        expect(isSameOriginPost(requestWith({ origin: 'https://evil.test' }))).toBe(false);
    });
});
