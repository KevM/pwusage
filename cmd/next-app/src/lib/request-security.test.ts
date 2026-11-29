import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { isCrossOriginRequest } from './request-security';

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
