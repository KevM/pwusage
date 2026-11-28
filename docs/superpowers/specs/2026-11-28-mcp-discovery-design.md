# MCP discovery — design

## Intent

PWUsage has a remote MCP server (`/api/mcp`, OAuth 2.1, PR #458), but no user can find
it: the only related UI is the Connections card at the bottom of Site Settings, which
lists apps *after* they connect and documents integration tokens only.

MCP is a checkmark feature for **existing users**, not a funnel. The value is ad-hoc
questions asked from an AI app — "Ask pwusage, can I charge my car right now?" — answered
by the read-only tools (`list_homes`, `get_live_status`, `get_daily_usage`,
`get_current_bill`, `get_smart_shift_outlook`). Success: someone wondering "does
PWUsage work with Claude / ChatGPT?" finds a yes and the URL to paste in under a minute.

## Goals

- A public page anyone can find, link to and search for, with the URL and setup steps.
- The Connections card says the MCP server exists and links to that page.
- One path from the footer.

## Non-goals

- Acquiring new users; marketing copy; SEO beyond the sitemap entry.
- iOS app changes (setup happens on a computer, in the AI app).
- In-app nudges: banners, modals, onboarding steps.
- New MCP tools or changes to the OAuth flow.

## Anti-goals

- Interrupting the Live view or dashboard to promote this.
- Showing a relative URL that can't be pasted (`BILLING_ENDPOINT` is relative today; the
  MCP URL must be absolute).

## Approaches considered

- **A. Settings card only.** Cheapest, but invisible outside the app: nothing to link
  from Discord or a news post, and nothing for a search to find.
- **B. Settings card + short public page.** *Chosen.* A checkmark only counts when
  people can see it.
- **C. B + iOS settings row.** Rejected: an extra release cycle in the iOS beta for a
  copy-the-URL row, when setup happens on a computer anyway.

## Design

**Public page at `/mcp`** (*Claude's call*: "MCP" is the word people search for and the
checkmark term; `/ai` was the alternative). It's a static server component that follows the
`/support` pattern (`PageShell` + `PageHeader` + `SectionCard`) and is public (no auth).
- Header: "Ask your AI assistant about your Powerwall", benefit first, with the example
  question.
- **Server URL** with a copy button: `${getAppBaseUrl()}/api/mcp`, so beta shows the
  beta origin.
- **What you can ask**: the five tools in plain words (homes, live power, daily use,
  current bill, Smart Shift outlook) and that access is read-only. It never changes the
  Powerwall.
- **Set up**, one short section per app: Claude (Settings → Connectors → Add custom
  connector), ChatGPT (connectors / developer mode), Cursor and VS Code (`mcp.json`
  snippet). Each one ends with "sign in with Tesla and choose which homes to share."
- **Disconnecting**: Site Settings → Connections, or Sign out everywhere.
- Metadata: title, description and canonical. Add `/mcp` to `PUBLIC_PATHS` in `sitemap.ts`.

**Connections card** (`src/components/site/Connections.tsx`): add a short "AI
assistants" paragraph above the integration-token copy, with the absolute MCP URL, a
copy button and a "Setup steps" link to `/mcp`. Update the card description if needed.
Integration-token behavior is unchanged.

**Footer**: add a "Use with AI assistants" Quick Link to `/mcp`.

**Copy** follows `docs/voice-and-terms.md`: plain, calm, title case for buttons, and
"Smart Shift" / "rate plan" from the word list.

## Outside the code (owner)

- News post via admin announcements: lands on the bell icon and links `/mcp`.
- Discord post linking `/mcp`.

## Left to the builder

- Exact per-client setup wording: verify each client's current menu path against its docs
  at build time. Clients rename these screens often.
- Whether the copy button is a small shared client component or reuses an existing one.
- Tests: page renders the absolute URL and is in the sitemap; Connections shows the MCP
  URL and the `/mcp` link.
