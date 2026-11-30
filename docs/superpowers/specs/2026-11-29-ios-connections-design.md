# iOS Connections parity

Date: 2026-11-29 · Size: small change

## Intent

The web app's Site Settings → Connections lets a homeowner connect AI assistants (MCP), manage
billing integration tokens, and sign out everywhere. iOS has none of it. Bring the same settings to
iOS, behaving exactly as the web does today.

## Goals

An iOS Settings **Connections** row opening a screen with, matching `Connections.tsx`:

- **AI assistants**: MCP server address with copy, "Setup steps" link to `/mcp`, connected AI apps
  with **Disconnect**.
- **Billing integration tokens**: list with **Revoke**, name field + **Create Token**, the new token
  shown once with copy, a curl example, and the Connection FAQ.
- **Sign out everywhere**, two-step confirm, same copy and server behavior as web (ends every
  session and revokes every connection); on success the app signs out locally.
- Row metadata as on web: source line, Connected/Created date, Last used / Never used, Shared
  across N homes.

## Non-goals

- No change to web behavior or copy. TRMNL keeps its own iOS row.
- No new endpoints; no PowerShell/Node examples on iOS (curl only).

## Approaches (iOS write requests)

`POST /api/oauth/grants` and `DELETE /api/oauth/grants/[id]` use `isSameOriginPost`, which rejects
iOS (no `Origin`/`Referer`). Considered: (1) switch those two routes to `isCrossOriginRequest`, as
sign-out-everywhere and `/api/user` already use — cross-site browser requests stay blocked and
`site_auth` is `SameSite=Lax`; (2) iOS spoofs `Origin`; (3) separate mobile routes. **Owner picked 1.**

## Design

- Server: swap the check on the two grants routes; route tests cover no-Origin allowed and foreign
  Origin / `Sec-Fetch-Site: cross-site` rejected. Update `Authentication.md`.
- iOS core: `MobileConnectionsAPI` + `MobileConnection` model mirroring `UserOAuthGrantSummary`.
- iOS app: `PWUsageAPI+Connections.swift`, `ConnectionsSettingsModel`, `ConnectionsSettingsView`,
  `SettingsDestination.connections`; row hidden when access is nil (demo, previews), like TRMNL.
- MCP URL: port `preferredMcpServerUrl` to Swift against the app's server base URL.
