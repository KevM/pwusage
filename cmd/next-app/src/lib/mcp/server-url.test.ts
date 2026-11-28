import { afterEach, describe, expect, it } from 'vitest';
import { mcpServerUrl, preferredMcpServerUrl } from './server-url';

describe('mcpServerUrl', () => {
    const prev = process.env.NEXT_PUBLIC_APP_URL;

    afterEach(() => {
        process.env.NEXT_PUBLIC_APP_URL = prev;
    });

    it('builds the absolute endpoint from an origin', () => {
        expect(mcpServerUrl('https://pwusage.fm.rodeo')).toBe('https://pwusage.fm.rodeo/api/mcp');
    });

    it('ignores a trailing slash on the origin', () => {
        expect(mcpServerUrl('https://pwusage.fm.rodeo/')).toBe('https://pwusage.fm.rodeo/api/mcp');
    });

    it('prefers the configured app URL over the page origin', () => {
        expect(preferredMcpServerUrl('https://preview-abc.vercel.app', 'https://pwusage.fm.rodeo'))
            .toBe('https://pwusage.fm.rodeo/api/mcp');
    });

    it('falls back to the page origin when no app URL is configured', () => {
        expect(preferredMcpServerUrl('https://preview-abc.vercel.app', undefined))
            .toBe('https://preview-abc.vercel.app/api/mcp');
    });

    it('defaults to the app base URL', () => {
        process.env.NEXT_PUBLIC_APP_URL = 'https://beta.example.com/';
        expect(mcpServerUrl()).toBe('https://beta.example.com/api/mcp');
    });
});
