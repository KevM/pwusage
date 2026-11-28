import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import McpPage, { metadata } from './page';

describe('/mcp page', () => {
    const prev = process.env.NEXT_PUBLIC_APP_URL;
    beforeEach(() => { process.env.NEXT_PUBLIC_APP_URL = 'https://pwusage.fm.rodeo'; });
    afterEach(() => { process.env.NEXT_PUBLIC_APP_URL = prev; });

    it('shows the absolute server address, setup per app, scope and how to disconnect', () => {
        const html = renderToStaticMarkup(<McpPage />);
        expect(html).toContain('https://pwusage.fm.rodeo/api/mcp');
        for (const text of ['Claude', 'ChatGPT', 'Cursor', 'VS Code', 'Should I charge my car now?', 'never changes your Powerwall', 'Connections', 'Sign out everywhere']) {
            expect(html).toContain(text);
        }
    });

    it('names the files the portable mcpServers snippet belongs in, not VS Code’s servers-format file', () => {
        const html = renderToStaticMarkup(<McpPage />);
        expect(html).toContain('.mcp.json');
        expect(html).toContain('~/.copilot/mcp-config.json');
        expect(html).not.toContain('.vscode/mcp.json');
    });

    it('gives Antigravity its own serverUrl snippet and covers the CLI and Mac app', () => {
        const html = renderToStaticMarkup(<McpPage />);
        for (const text of ['Antigravity', '~/.gemini/config/mcp_config.json', 'serverUrl', 'agy', 'Mac app']) {
            expect(html).toContain(text);
        }
        expect(metadata.description).toContain('Antigravity');
    });

    it('tells ChatGPT desktop users which server type to choose', () => {
        expect(renderToStaticMarkup(<McpPage />)).toContain('Streamable HTTP');
    });

    it('is canonical at /mcp', () => {
        expect(metadata.alternates?.canonical).toBe('/mcp');
    });
});
