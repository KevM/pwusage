import { getAppBaseUrl } from '../url-utils';

export const MCP_PATH = '/api/mcp';

/**
 * The absolute MCP endpoint users paste into an AI app, and the canonical OAuth
 * `resource` the server accepts. Safe in client bundles (no `node:` imports).
 */
export function mcpServerUrl(origin: string = getAppBaseUrl()): string {
    return new URL(MCP_PATH, origin).href;
}

/**
 * For client components: the configured app URL when set (what /api/mcp compares
 * against), else the page's own origin, which /api/mcp also accepts when unset.
 * Avoids `getAppBaseUrl()`'s server-only VERCEL_URL and localhost fallbacks.
 */
export function preferredMcpServerUrl(
    fallbackOrigin: string,
    appUrl: string | undefined,
): string {
    return mcpServerUrl(appUrl || fallbackOrigin);
}
