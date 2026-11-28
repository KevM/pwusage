import { afterEach, describe, expect, it } from 'vitest';
import { mcpServerUrl } from './server-url';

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

    it('defaults to the app base URL', () => {
        process.env.NEXT_PUBLIC_APP_URL = 'https://beta.example.com/';
        expect(mcpServerUrl()).toBe('https://beta.example.com/api/mcp');
    });
});
