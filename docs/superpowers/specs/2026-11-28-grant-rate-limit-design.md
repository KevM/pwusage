# Per-grant rate limit for MCP and billing integration

## Why

A leaked or runaway OAuth token (MCP connector or billing integration) can call `/api/mcp` and
`/api/integrations/v1/billing` without bound. Tesla refreshes are already throttled per site, so the
exposure is Vercel function time and Supabase reads/egress (500 MB shared Prod+Dev quota).

## Approaches

- **Cloudflare WAF rate limiting** — rejected: the site isn't proxied through Cloudflare, Free plan
  keys on IP only, and MCP clients share vendor egress IPs, so one IP limit throttles every user.
- **In-memory per instance** (like `/api/oauth/register`) — rejected: counts don't add up across
  Vercel instances.
- **Postgres counter per grant** — chosen: shared across instances, keyed on the token's grant, one
  small round trip per request.

## Design

- Table `GrantRateLimit (grant_id PK → OAuth grant, ON DELETE CASCADE; window_start; count)`, RLS per
  the migration template. At most one row per grant; no cleanup job.
- One atomic upsert per request: reset to 1 when the window has elapsed, else increment; return the
  count and window start.
- Limit: 60 requests per 60-second fixed window per grant, shared by MCP and billing.
- Checked right after `authenticateGrantToken` succeeds, before any work.
- Over the limit → `429` with `Retry-After` (seconds until the window ends). MCP keeps its CORS
  headers.
- Limiter DB error → fail closed with `503` + `Retry-After: 5` (the limiter shares the database it
  protects, so an error signals distress), except a missing table (`42P01`) → allow. Log a warning.

## Non-goals

- Unauthenticated floods / IP limits (Vercel firewall territory).
- Replacing the in-memory DCR registration limiter.
- Other bearer-token routes (TRMNL, mobile).

## Left to the builder

Repo/service split, exact log event names, test structure.
