# MCP Discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let existing users find PWUsage's MCP server: a public `/mcp` setup page, a footer link, and an MCP entry in Site Settings → Connections.

**Architecture:** One isomorphic helper builds the absolute MCP URL; the OAuth validator and both UI surfaces use it, so the URL shown is the one the server accepts. `/mcp` is a static public server component following `/support`; a small client `CopyField` gives copy-to-clipboard with selectable fallback text.

**Tech Stack:** Next.js App Router, React, Tailwind, Vitest (`renderToStaticMarkup` tests).

**Spec:** `docs/superpowers/specs/2026-11-28-mcp-discovery-design.md`

All commands run from `cmd/next-app`.

## Global Constraints

- The displayed MCP URL is absolute, built from `getAppBaseUrl()` (beta shows the beta origin), never relative.
- Copy follows `docs/voice-and-terms.md`: plain, calm, no exclamation marks, title case for buttons, sentence case for body; "Smart Shift" and "rate plan" from the word list.
- Read-only: copy says AI apps can read, and never change, the Powerwall.
- No iOS changes, no in-app banners, no MCP tool or OAuth flow changes.
- Fix any compiler or lint warnings you see, even pre-existing.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. `NEXT_PUBLIC_APP_URL` with a trailing slash → URL is `https://host/api/mcp`, never `//api/mcp`. (Task 1 test.)
2. Clipboard unavailable (insecure context, denied permission) → the URL stays visible and selectable, and a failure message appears; nothing throws. (Task 2 `copyText` test.)
3. Phone width → the long URL wraps instead of forcing horizontal scroll (`break-all`). (Task 2 test.)
4. Signed-out visitor opens `/mcp` → the page renders with no auth or database access. (Task 2 render test runs with no mocks.)
5. A user who connects then wants out → the page says how to disconnect (Site Settings → Connections, Sign out everywhere). (Task 2 test.)

---

### Task 1: Shared MCP server URL helper

**Files:**
- Create: `src/lib/mcp/server-url.ts`
- Create: `src/lib/mcp/server-url.test.ts`
- Modify: `src/lib/oauth/validation.ts:92-94` (`expectedMcpResource`)

**Interfaces:**
- Produces: `export const MCP_PATH = '/api/mcp'` and `export function mcpServerUrl(origin?: string): string` — defaults to `getAppBaseUrl()`. Safe to import from client components (no `node:` imports; `validation.ts` imports `node:crypto`, so the UI must not import it).

- [ ] **Step 1: Write the failing tests** in `server-url.test.ts`

```ts
it('builds the absolute endpoint from an origin', () => {
    expect(mcpServerUrl('https://pwusage.fm.rodeo')).toBe('https://pwusage.fm.rodeo/api/mcp');
});
it('ignores a trailing slash on the origin', () => {
    expect(mcpServerUrl('https://pwusage.fm.rodeo/')).toBe('https://pwusage.fm.rodeo/api/mcp');
});
it('defaults to the app base URL', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://beta.example.com/'; // restore in afterEach
    expect(mcpServerUrl()).toBe('https://beta.example.com/api/mcp');
});
```

- [ ] **Step 2: Run** `npm test -- --run src/lib/mcp/server-url.test.ts` — expect FAIL (module not found).
- [ ] **Step 3: Implement** `mcpServerUrl` with `new URL(MCP_PATH, origin).href`. `url-utils.ts` has `import { NextRequest } from 'next/server'` used only as a type; change it to `import type` so the helper is safe in client bundles. Make `expectedMcpResource(origin)` return `mcpServerUrl(origin)` so there is one definition.
- [ ] **Step 4: Run** `npm test -- --run src/lib/mcp/server-url.test.ts src/lib/oauth` — expect PASS (existing OAuth tests unchanged).
- [ ] **Step 5: Commit** — `refactor(mcp): share the MCP server URL helper`

---

### Task 2: Public `/mcp` page, copy field, sitemap, footer

**Files:**
- Create: `src/components/ui/CopyField.tsx`, `src/components/ui/CopyField.test.tsx`
- Create: `src/app/mcp/page.tsx`, `src/app/mcp/page.test.tsx`
- Modify: `src/app/sitemap.ts` (`PUBLIC_PATHS`), `src/app/sitemap.test.ts`
- Modify: `src/components/Footer.tsx`, `src/components/Footer.test.tsx`
- Modify: `cmd/next-app/README.md` § Remote MCP Server — one line pointing users to `/mcp`

**Interfaces:**
- Consumes: `mcpServerUrl()` (Task 1).
- Produces: `'use client'` `export function CopyField({ value, label }: { value: string; label: string })` and `export async function copyText(text: string, clipboard?: Pick<Clipboard, 'writeText'>): Promise<boolean>` (defaults to `navigator.clipboard`; returns `false` on rejection or when the clipboard is missing).

- [ ] **Step 1: Write the failing tests**

`CopyField.test.tsx`:
```tsx
it('shows the value as selectable, wrapping text with a Copy button', () => {
    const html = renderToStaticMarkup(<CopyField value="https://x.test/api/mcp" label="Server URL" />);
    expect(html).toContain('https://x.test/api/mcp');
    expect(html).toContain('break-all');
    expect(html).toContain('>Copy<');
});
it('reports failure instead of throwing when the clipboard rejects', async () => {
    await expect(copyText('x', { writeText: () => Promise.reject(new Error('denied')) })).resolves.toBe(false);
});
it('reports failure when there is no clipboard', async () => {
    await expect(copyText('x', undefined as never)).resolves.toBe(false);
});
```

`page.test.tsx` (no mocks — proves the page needs no auth or DB), with `NEXT_PUBLIC_APP_URL = 'https://pwusage.fm.rodeo'`:
```tsx
const html = renderToStaticMarkup(<McpPage />);
expect(html).toContain('https://pwusage.fm.rodeo/api/mcp');
for (const text of ['Claude', 'ChatGPT', 'Cursor', 'VS Code', 'Smart Shift', 'never changes your Powerwall', 'Connections', 'Sign out everywhere'])
    expect(html).toContain(text);
expect(metadata.alternates?.canonical).toBe('/mcp');
```

`sitemap.test.ts`: add `'/mcp'` to the included-paths loop. `Footer.test.tsx`: expect `href="/mcp"` and `Use with AI assistants`.

- [ ] **Step 2: Run** `npm test -- --run src/components/ui/CopyField.test.tsx src/app/mcp src/app/sitemap.test.ts src/components/Footer.test.tsx` — expect FAIL.

- [ ] **Step 3: Implement `CopyField`** — URL in a `<code className="break-all select-all">`, a `Button` labelled `Copy` that becomes `Copied`; on `false` show `Couldn’t copy. Select the address and copy it.` in a `role="alert"` line.

- [ ] **Step 4: Implement `src/app/mcp/page.tsx`** following `src/app/support/page.tsx` (`PageShell` / `PageHeader` / `SectionCard`). Metadata via `socialMetadata` with title `Use pwusage with AI assistants`, a one-sentence description, `alternates: { canonical: '/mcp' }`. Content, in order:
  - Header title `Ask your AI assistant about your Powerwall`; description: `Connect pwusage to Claude, ChatGPT and other AI apps, then ask questions like “Can I charge my car right now?”`
  - **Server address** — `<CopyField value={mcpServerUrl()} label="Server address" />`.
  - **What you can ask** — homes on your account, live power (solar, battery, grid, home use), daily energy use, this billing cycle’s bill, and the Smart Shift outlook. Then: `Access is read-only. Your AI app can read this data, and it never changes your Powerwall.`
  - **Set up** — one short paragraph per app: Claude, ChatGPT, Cursor, VS Code. For each, look up the current menu path or config format in that app's docs (Context7 or the vendor's docs) before writing it; for Cursor and VS Code include the JSON config snippet with the server address. End the section with: `Your AI app opens pwusage. Sign in with Tesla and choose which homes to share.`
  - **Disconnect** — `Go to your home’s settings, then Connections, to disconnect an app. Sign out everywhere disconnects every app at once.`

- [ ] **Step 5: Add** `'/mcp'` to `PUBLIC_PATHS`; add the footer `<Link href="/mcp">Use with AI assistants</Link>` after Support; update the README line.
- [ ] **Step 6: Run** the Step 2 command — expect PASS.
- [ ] **Step 7: Commit** — `feat(web): add MCP setup page and footer link`

---

### Task 3: MCP entry in the Connections card

**Files:**
- Modify: `src/components/site/Connections.tsx`
- Modify: `src/components/site/Connections.test.tsx`
- Modify: `Authentication.md` (repo root) § Remote MCP Server — note that users find setup steps at `/mcp`

**Interfaces:**
- Consumes: `mcpServerUrl()` (Task 1), `CopyField` (Task 2).
- Produces: `export function McpServerNotice({ mcpUrl }: { mcpUrl: string })`.

- [ ] **Step 1: Write the failing test**

```tsx
it('tells users about the MCP server with its address and setup link', () => {
    const html = renderToStaticMarkup(<McpServerNotice mcpUrl="https://pwusage.fm.rodeo/api/mcp" />);
    expect(html).toContain('https://pwusage.fm.rodeo/api/mcp');
    expect(html).toContain('href="/mcp"');
    expect(html).toContain('Setup steps');
});
```

- [ ] **Step 2: Run** `npm test -- --run src/components/site/Connections.test.tsx` — expect FAIL.
- [ ] **Step 3: Implement `McpServerNotice`** — a short heading `AI assistants`, one sentence `Add this address to Claude, ChatGPT or another AI app to ask questions about this home.`, the `CopyField`, and a `Setup steps` link to `/mcp`. Render it in `Connections` above the integration-token paragraph with `mcpUrl={mcpServerUrl()}`. Leave integration-token behavior unchanged.
- [ ] **Step 4: Run** the Step 2 command — expect PASS.
- [ ] **Step 5: Full verification** — `npm run lint && npm run typecheck && npm test -- --run && npm run build`, all clean with no warnings.
- [ ] **Step 6: Commit** — `feat(web): point Connections to the MCP server`

## Outside the code (owner, after merge)

- News post via admin announcements linking `/mcp`.
- Discord post linking `/mcp`.
