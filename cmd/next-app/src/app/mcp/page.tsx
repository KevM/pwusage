import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { CopyField } from '@/components/ui/CopyField';
import { mcpServerUrl } from '@/lib/mcp/server-url';
import { socialMetadata } from '@/lib/social-metadata';

const TITLE = 'Use pwusage with AI assistants';
const DESCRIPTION = 'Connect pwusage to Claude, ChatGPT, Cursor, VS Code or Antigravity and ask about your Powerwall, energy use and bill.';

export const metadata: Metadata = {
    title: `${TITLE} | Powerwall Usage`,
    description: DESCRIPTION,
    alternates: { canonical: '/mcp' },
    ...socialMetadata({ title: TITLE, description: DESCRIPTION }),
};

function ConfigSnippet({ children }: { children: string }) {
    return (
        <pre className="overflow-x-auto rounded-md border border-border bg-bg-muted p-3 text-xs"><code>{children}</code></pre>
    );
}

export default function McpPage() {
    const url = mcpServerUrl();
    const cursorConfig = JSON.stringify({ mcpServers: { pwusage: { url } } }, null, 2);
    const vscodeConfig = JSON.stringify({ mcpServers: { pwusage: { type: 'http', url } } }, null, 2);

    const antigravityConfig = JSON.stringify({ mcpServers: { pwusage: { serverUrl: url } } }, null, 2);

    return (
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <PageHeader
                title="Ask your AI assistant about your Powerwall"
                description="Connect pwusage to Claude, ChatGPT and other AI apps, then ask questions about your home’s energy use."
                className="mb-8"
            />
            <div className="space-y-6 text-gray-700 dark:text-gray-300">
                <SectionCard title="Server address" bodyClassName="space-y-4">
                    <p>Add this address to your AI app as a custom connector or MCP server.</p>
                    <CopyField value={url} label="Server address" />
                </SectionCard>
                <SectionCard title="What you can ask about" bodyClassName="space-y-4">
                    <ul className="list-disc space-y-1 pl-5">
                        <li>The homes on your account</li>
                        <li>Live power: solar, battery, grid and home use</li>
                        <li>Daily energy use</li>
                        <li>This billing cycle’s bill</li>
                        <li>“Should I charge my car now?”</li>
                    </ul>
                    <p>Access is read-only. Your AI app can read this data, and it never changes your Powerwall.</p>
                </SectionCard>
                <SectionCard title="Set up" bodyClassName="space-y-4">
                    <div className="space-y-2">
                        <h3 className="font-semibold text-foreground">Claude</h3>
                        <p>Go to Customize, then Connectors. Select Add, then Custom, then Web. Name it pwusage, paste the server address and continue.</p>
                    </div>
                    <div className="space-y-2">
                        <h3 className="font-semibold text-foreground">ChatGPT</h3>
                        <p>Go to Plugins, select the plus button, then Add custom MCP server. Name it pwusage and paste the server address. In the desktop app, choose Streamable HTTP, leave the token and header fields empty, save, then sign in. Custom MCP servers are available on some ChatGPT plans.</p>
                    </div>
                    <div className="space-y-2">
                        <h3 className="font-semibold text-foreground">Cursor</h3>
                        <p>Add pwusage to <code>~/.cursor/mcp.json</code>:</p>
                        <ConfigSnippet>{cursorConfig}</ConfigSnippet>
                    </div>
                    <div className="space-y-2">
                        <h3 className="font-semibold text-foreground">VS Code</h3>
                        <p>Run Chat: Open Customizations, then MCP Servers, then Add Server, and paste the server address. Or add it to <code>.mcp.json</code> in your workspace, or to <code>~/.copilot/mcp-config.json</code> for every workspace:</p>
                        <ConfigSnippet>{vscodeConfig}</ConfigSnippet>
                    </div>
                    <div className="space-y-2">
                        <h3 className="font-semibold text-foreground">Antigravity</h3>
                        <p>Add pwusage to <code>~/.gemini/config/mcp_config.json</code>:</p>
                        <ConfigSnippet>{antigravityConfig}</ConfigSnippet>
                        <p>In the <code>agy</code> CLI, run <code>/mcp</code> to sign in. In the Mac app, quit and reopen it, select Customizations, then Installed, and under MCP Servers select Authenticate. If Antigravity asks for a code, copy it from your browser.</p>
                    </div>
                    <p>Your AI app opens pwusage. Sign in with Tesla and choose which homes to share.</p>
                </SectionCard>
                <SectionCard title="Disconnect" bodyClassName="space-y-4">
                    <p>Go to your home’s settings, then Connections, to disconnect an app. Sign out everywhere disconnects every app at once.</p>
                </SectionCard>
            </div>
        </PageShell>
    );
}
