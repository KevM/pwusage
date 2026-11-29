import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockAuthenticateGrantToken = vi.fn();
const mockGetSite = vi.fn();
const mockCheckGrantRateLimit = vi.fn();
const mockCreateServer = vi.fn();

vi.mock('@/lib/oauth/oauth-repo', () => ({
    authenticateGrantToken: (...args: unknown[]) => mockAuthenticateGrantToken(...args),
}));

vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSite(...args: unknown[]) {
            return mockGetSite(...args);
        }
    },
}));

vi.mock('@/lib/observability', () => ({
    observeRoute: (_route: string, fn: (req: Request) => Promise<Response>) => fn,
    logEvent: vi.fn(),
}));

vi.mock('@/lib/grant-rate-limit', async (importOriginal) => {
    const { grantRateLimitRejection: actualRejection } = await importOriginal<typeof import('@/lib/grant-rate-limit')>();
    return {
    checkGrantRateLimit: (...args: unknown[]) => mockCheckGrantRateLimit(...args),
    grantRateLimitResponseHeaders: ({ retryAfterSeconds }: { retryAfterSeconds: number }) => ({ 'Retry-After': String(retryAfterSeconds) }),
    grantRateLimitRejection: actualRejection,
    };
});

vi.mock('@/lib/mcp/server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/mcp/server')>();
    return {
        ...actual,
        createPwusageMcpServer: (...args: Parameters<typeof actual.createPwusageMcpServer>) => {
            mockCreateServer(...args);
            return actual.createPwusageMcpServer(...args);
        },
    };
});

import { DELETE, GET, OPTIONS, POST } from './route';

describe('/api/mcp route', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockCheckGrantRateLimit.mockResolvedValue({ allowed: true });
        process.env.NEXT_PUBLIC_APP_URL = 'https://pwusage.fm.rodeo';
    });

    it('returns 405 on GET and DELETE', async () => {
        const getRes = await GET();
        expect(getRes.status).toBe(405);
        const delRes = await DELETE();
        expect(delRes.status).toBe(405);
    });

    it('returns 401 with WWW-Authenticate resource_metadata when unauthenticated', async () => {
        mockAuthenticateGrantToken.mockResolvedValueOnce(null);
        const res = await POST(new Request('https://pwusage.fm.rodeo/api/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }));
        expect(res.status).toBe(401);
        expect(mockCheckGrantRateLimit).not.toHaveBeenCalled();
        expect(res.headers.get('www-authenticate')).toBe(
            'Bearer resource_metadata="https://pwusage.fm.rodeo/.well-known/oauth-protected-resource"',
        );
    });

    it('returns 429 with Retry-After and CORS when the grant is over its rate limit', async () => {
        mockAuthenticateGrantToken.mockResolvedValueOnce({
            grantId: 'grant-1', userId: 'user-1', clientId: 'pwu_client_1', clientName: 'Claude',
            scopes: ['billing:read'], authorizedSiteIds: ['site-1'],
        });
        mockCheckGrantRateLimit.mockResolvedValueOnce({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 30 });
        const res = await POST(new Request('https://pwusage.fm.rodeo/api/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pwu_oat_valid' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }));
        expect(res.status).toBe(429);
        expect(res.headers.get('retry-after')).toBe('30');
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(res.headers.get('access-control-expose-headers')).toContain('Retry-After');
        expect(await res.json()).toEqual({ error: 'rate_limited' });
        expect(mockCheckGrantRateLimit).toHaveBeenCalledWith('grant-1');
        expect(mockCreateServer).not.toHaveBeenCalled();
    });

    it('returns 503 with Retry-After and CORS when the limiter cannot reach the database', async () => {
        mockAuthenticateGrantToken.mockResolvedValueOnce({
            grantId: 'grant-1', userId: 'user-1', clientId: 'pwu_client_1', clientName: 'Claude',
            scopes: ['billing:read'], authorizedSiteIds: ['site-1'],
        });
        mockCheckGrantRateLimit.mockResolvedValueOnce({ allowed: false, reason: 'unavailable', retryAfterSeconds: 5 });
        const res = await POST(new Request('https://pwusage.fm.rodeo/api/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pwu_oat_valid' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }));
        expect(res.status).toBe(503);
        expect(res.headers.get('retry-after')).toBe('5');
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(await res.json()).toEqual({ error: 'temporarily_unavailable' });
        expect(mockCreateServer).not.toHaveBeenCalled();
    });

    it('returns serverInfo icons on initialize', async () => {
        mockAuthenticateGrantToken.mockResolvedValueOnce({
            grantId: 'grant-1',
            userId: 'user-1',
            clientId: 'pwu_client_1',
            clientName: 'Claude',
            scopes: ['billing:read', 'usage:read'],
            authorizedSiteIds: ['site-1'],
        });

        const initRes = await POST(new Request('https://pwusage.fm.rodeo/api/mcp', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                Authorization: 'Bearer pwu_oat_valid',
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                    protocolVersion: '2025-11-25',
                    capabilities: {},
                    clientInfo: { name: 'test-client', version: '1.0.0' },
                },
            }),
        }));
        expect(initRes.status).toBe(200);
        const initJson = await initRes.json();
        expect(initJson.result.serverInfo).toEqual({
            name: 'pwusage',
            title: 'PWUsage',
            version: '1.0.0',
            websiteUrl: 'https://pwusage.fm.rodeo',
            icons: [
                {
                    src: 'https://pwusage.fm.rodeo/mcp-icon.png',
                    mimeType: 'image/png',
                    sizes: ['256x256'],
                },
                {
                    src: 'https://pwusage.fm.rodeo/icon.png',
                    mimeType: 'image/png',
                    sizes: ['1024x1024'],
                },
            ],
        });
    });

    it('handles tools/list and tools/call over stateless Streamable HTTP', async () => {
        mockAuthenticateGrantToken.mockResolvedValue({
            grantId: 'grant-1',
            userId: 'user-1',
            clientId: 'pwu_client_1',
            clientName: 'Claude',
            scopes: ['billing:read', 'usage:read'],
            authorizedSiteIds: ['site-1'],
        });
        mockGetSite.mockResolvedValueOnce({
            id: 'site-1',
            name: 'Main Home',
            utility: 'PG&E',
            timezone: 'America/Los_Angeles',
            billing_start_day: 1,
            billing_start_day_confirmed_at: new Date('2026-11-01T00:00:00Z'),
            tariffs: [{ id: 1 }],
        });

        const listRes = await POST(new Request('https://pwusage.fm.rodeo/api/mcp', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                Authorization: 'Bearer pwu_oat_valid',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }));
        expect(listRes.status).toBe(200);
        const listJson = await listRes.json();
        const toolNames = (listJson.result.tools as Array<{ name: string }>).map(t => t.name);
        expect(toolNames).toEqual(
            expect.arrayContaining([
                'list_homes',
                'get_live_status',
                'get_current_bill',
                'get_smart_shift_outlook',
                'get_daily_usage',
            ]),
        );

        const callRes = await POST(new Request('https://pwusage.fm.rodeo/api/mcp', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                Authorization: 'Bearer pwu_oat_valid',
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: 'list_homes', arguments: {} },
            }),
        }));
        expect(callRes.status).toBe(200);
        const callJson = await callRes.json();
        const text = callJson.result.content[0].text as string;
        expect(JSON.parse(text).homes[0].siteId).toBe('site-1');
    });

    it('lets browser MCP clients on other origins preflight, call, and read the auth challenge (CORS)', async () => {
        const preflight = await OPTIONS();
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
        expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
        const allowed = (preflight.headers.get('access-control-allow-headers') ?? '').toLowerCase();
        for (const header of ['authorization', 'content-type', 'mcp-protocol-version']) {
            expect(allowed).toContain(header);
        }

        mockAuthenticateGrantToken.mockResolvedValueOnce(null);
        const challenge = await POST(new Request('https://pwusage.fm.rodeo/api/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://inspector.example' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }));
        expect(challenge.status).toBe(401);
        expect(challenge.headers.get('access-control-allow-origin')).toBe('*');
        expect((challenge.headers.get('access-control-expose-headers') ?? '').toLowerCase()).toContain('www-authenticate');

        mockAuthenticateGrantToken.mockResolvedValueOnce({
            grantId: 'grant-1', userId: 'user-1', clientId: 'pwu_client_1', clientName: 'Claude',
            scopes: ['billing:read', 'usage:read'], authorizedSiteIds: ['site-1'],
        });
        const ok = await POST(new Request('https://pwusage.fm.rodeo/api/mcp', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
                Authorization: 'Bearer pwu_oat_valid', Origin: 'https://inspector.example',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }));
        expect(ok.status).toBe(200);
        expect(ok.headers.get('access-control-allow-origin')).toBe('*');

        expect((await GET()).headers.get('access-control-allow-origin')).toBe('*');
    });
});
