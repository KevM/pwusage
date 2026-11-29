# Per-grant Rate Limit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cap each OAuth grant at 60 requests per minute across `/api/mcp` and `/api/integrations/v1/billing`.

**Architecture:** A Postgres row per grant holds a fixed-window counter, bumped by one atomic upsert. A small module exposes `checkGrantRateLimit(grantId)`; both routes call it right after token auth and return 429 when over.

**Tech Stack:** Next.js route handlers, `pg` pool (`@/lib/db`), Vitest.

**Spec:** `docs/superpowers/specs/2026-11-28-grant-rate-limit-design.md`

## Global Constraints

- Limit: 60 requests per 60-second fixed window per grant, shared by both routes.
- Over limit → HTTP 429 with `Retry-After` = whole seconds until window end (minimum 1).
- Limiter DB error → allow the request and `logEvent('warn', 'grant_rate_limit.error', …)`.
- New table enables RLS / revokes PUBLIC, anon, authenticated / grants service_role (generator boilerplate). Migration idempotent, created with `npm run db:migration:create`.
- No `any`. Files kebab-case.

## Review Focus

- Revoked/deleted grant → its counter row disappears (FK `ON DELETE CASCADE` to `"OAuthGrant"(id)`).
- First request ever for a grant → allowed, count 1 (INSERT path).
- Request just after window expiry → counter resets to 1, not 61.
- 401 (bad token) requests never touch the limiter (check sits after auth).
- MCP 429 still carries CORS headers so browser clients can read it.

---

### Task 1: Counter table + limiter module

**Files:**
- Create: `cmd/next-app/db-migrations/<generated>_grant_rate_limit.sql`
- Create: `cmd/next-app/src/lib/grant-rate-limit.ts`
- Test: `cmd/next-app/src/lib/grant-rate-limit.test.ts`

**Interfaces:**
- Produces:
  - `GRANT_RATE_LIMIT_MAX = 60`, `GRANT_RATE_LIMIT_WINDOW_SECONDS = 60`
  - `type GrantRateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number }`
  - `checkGrantRateLimit(grantId: string, now?: Date): Promise<GrantRateLimitResult>`
  - `grantRateLimitResponseHeaders(result: { retryAfterSeconds: number }): Record<string, string>` → `{ 'Retry-After': String(n) }`

- [ ] **Step 1: Generate migration** — `npm run db:migration:create grant_rate_limit`, then add:

```sql
CREATE TABLE IF NOT EXISTS "GrantRateLimit" (
    grant_id uuid PRIMARY KEY REFERENCES "OAuthGrant"(id) ON DELETE CASCADE,
    window_start timestamptz NOT NULL,
    count integer NOT NULL
);
```
plus the RLS/grant boilerplate for `"GrantRateLimit"`.

- [ ] **Step 2: Write failing tests** (mock `@/lib/db` `pool.query`, `@/lib/observability` `logEvent`):
  - `allows when returned count <= 60` → `{ allowed: true }`; asserts one query with params `[grantId, now, 60]` (seconds) and SQL containing `ON CONFLICT (grant_id)`.
  - `blocks when count is 61` with `window_start = now - 15s` → `{ allowed: false, retryAfterSeconds: 45 }`.
  - `retryAfterSeconds is at least 1` when window_start = now - 59.9s.
  - `fails open on query error` → `{ allowed: true }` and `logEvent('warn', 'grant_rate_limit.error', expect.objectContaining({ grantId }))`.

- [ ] **Step 3: Run** `npm test -- --run src/lib/grant-rate-limit.test.ts` → FAIL (module missing).

- [ ] **Step 4: Implement.** Single statement:

```sql
INSERT INTO "GrantRateLimit" (grant_id, window_start, count) VALUES ($1, $2, 1)
ON CONFLICT (grant_id) DO UPDATE SET
  window_start = CASE WHEN "GrantRateLimit".window_start <= $2 - make_interval(secs => $3)
                      THEN $2 ELSE "GrantRateLimit".window_start END,
  count = CASE WHEN "GrantRateLimit".window_start <= $2 - make_interval(secs => $3)
               THEN 1 ELSE "GrantRateLimit".count + 1 END
RETURNING window_start, count
```
`retryAfterSeconds = max(1, ceil((window_start + 60s − now) / 1000))`.

- [ ] **Step 5: Run tests** → PASS. Apply migration locally if a local Postgres is available; otherwise CI's Dev-DB run validates it.

- [ ] **Step 6: Commit** `feat(web): add per-grant rate limit counter`

### Task 2: Enforce in MCP and billing routes

**Files:**
- Modify: `cmd/next-app/src/app/api/mcp/route.ts` (after the `!ctx` 401 block)
- Modify: `cmd/next-app/src/app/api/integrations/v1/billing/route.ts` (after the 401 block, before scope check)
- Test: `cmd/next-app/src/app/api/mcp/route.test.ts`, `cmd/next-app/src/app/api/integrations/v1/billing/route.test.ts`

**Interfaces:**
- Consumes: `checkGrantRateLimit`, `grantRateLimitResponseHeaders` from Task 1; `ctx.grantId` / `grant.grantId`.

- [ ] **Step 1: Failing tests** — in both files `vi.mock('@/lib/grant-rate-limit', …)` defaulting to `{ allowed: true }`:
  - MCP `returns 429 with Retry-After and CORS when the grant is over its limit` (mock `{ allowed: false, retryAfterSeconds: 30 }`): status 429, `Retry-After: 30`, `Access-Control-Allow-Origin: *`, body `{ error: 'rate_limited' }`, MCP server not created.
  - MCP `does not consult the limiter for an invalid token` → 401, limiter not called.
  - Billing `returns 429 with Retry-After when over limit`: status 429, `Retry-After`, `Cache-Control: private, no-store`, `readCurrentBilling`/site lookup not called.
  - Billing `calls the limiter with the grant id` on a normal 200.

- [ ] **Step 2: Run** both test files → new tests FAIL.

- [ ] **Step 3: Implement** the check in both routes (429 JSON `{ error: 'rate_limited' }`; MCP spreads `CORS_HEADERS`, billing spreads `PRIVATE_RESPONSE`). Log `logEvent('warn', 'grant_rate_limit.blocked', { grantId, route })`.

- [ ] **Step 4: Full verification** from `cmd/next-app`: `npm run lint`, `npm run typecheck`, `npm test -- --run`, `npm run build` — all pass.

- [ ] **Step 5: Commit** `feat(web): rate-limit MCP and billing integration per grant`; update `Authentication.md` MCP/integration section with one line on the limit in the same commit.
