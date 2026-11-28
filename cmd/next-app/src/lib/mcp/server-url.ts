import { getAppBaseUrl } from '../url-utils';

export const MCP_PATH = '/api/mcp';

/**
 * The absolute MCP endpoint users paste into an AI app, and the canonical OAuth
 * `resource` the server accepts. Safe in client bundles (no `node:` imports).
 */
export function mcpServerUrl(origin: string = getAppBaseUrl()): string {
    return new URL(MCP_PATH, origin).href;
}
