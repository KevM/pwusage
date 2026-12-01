# Web Unified Sign-In-Required Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every signed-in web surface shows one full-screen "sign in again" view when the session is missing/expired/revoked or the user's Tesla connection needs reconnecting — on page load and mid-visit.

**Architecture:** A server helper `resolveReauthReason()` decides the state; signed-in pages render `<SignInRequired>` when it returns a reason. In the browser, an `AuthRequiredProvider` in the root layout installs a `window.fetch` interceptor that classifies `/api/site/*`, `/api/sites` and `/api/auth/status` responses (401 / 409 `TESLA_CONNECTION_REQUIRED`) and swaps the page for the same screen. Server-action failures probe a new `GET /api/auth/status`.

**Tech Stack:** Next.js 15 App Router, TypeScript (no `any`), Tailwind, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-01-web-unified-reauth-design.md`

All paths below are relative to `cmd/next-app/`. Commands run from `cmd/next-app/`.

## Global Constraints

- Strict TypeScript, never `any`.
- Tailwind theme vars (`bg-bg-base`, `text-foreground`), not hardcoded colours + `dark:`; 4.5:1 contrast (`src/app/contrast.test.ts`).
- Buttons via `ui/Button` (`renderAs="span"` inside links); raw links/buttons carry `tabIndex={0}`.
- Copy follows `docs/voice-and-terms.md`. Exact strings:
  - `signed-out`: title "Sign in to continue", body "Sign in with your Tesla account to see your Powerwall."
  - `session-expired`: title "Your session expired", body "Your session expired. Sign in to continue."
  - `tesla-reconnect`: title "Reconnect Tesla", body "PWUsage lost access to your Tesla account. Sign in with Tesla to reconnect and continue."
  - Primary button "Sign in with Tesla"; secondary "Sign out".
- The login link is `/login?callback=<encodeURIComponent(path+search)>`, followed by full document navigation (plain `<a>`, `prefetch` never).
- No change to `proxy.ts`, JWT/refresh logic, iOS, or `MobileLiveContract`.
- TDD: each task's test fails first.

## Review Focus

1. Signed-out visitor on public pages (`/`, `/news`, `/about`): the news icon / announcements 401 must NOT trigger the takeover — test in Task 3 (`ignores /api/announcements`).
2. Dev DB copy (refresh_token NULL, `tesla_refresh_state='ready'`): must yield `tesla-reconnect`, not "fine" — test in Task 1.
3. Many parallel polls all 401 at once: screen renders once, no repeated navigation to `/login` — test in Task 3 (`reports once`).
4. `/account-delete` with a broken Tesla connection still renders the delete page — test in Task 5.
5. Interceptor must not consume the response body the caller reads (409 body inspected via `clone()`) — test in Task 3 (`caller can still read body`).

---

### Task 1: `resolveReauthReason` + `/api/auth/status`

**Files:**
- Create: `src/lib/reauth.ts`, `src/lib/reauth.test.ts`
- Modify: `src/lib/user-repo.ts` (add `getTeslaConnectionState`)
- Create: `src/app/api/auth/status/route.ts`, `src/app/api/auth/status/route.test.ts`

**Interfaces:**
- Produces:
  - `export type ReauthReason = 'signed-out' | 'session-expired' | 'tesla-reconnect';` (in `src/lib/reauth.ts`, importable by client code — keep the type in a file with no server imports: put it in `src/lib/reauth-reason.ts` and re-export from `reauth.ts`).
  - `export async function resolveReauthReason(options?: { requireTesla?: boolean }): Promise<ReauthReason | null>` — `requireTesla` defaults to `true`.
  - `UserRepo.getTeslaConnectionState(userId: string): Promise<(TeslaConnectionState & { has_refresh_token: boolean }) | null>` — selects only `is_active, auth_status, tesla_refresh_state, refresh_lock_expires, tesla_refresh_retry_after, (refresh_token IS NOT NULL AND refresh_token <> '') AS has_refresh_token`; no decryption.
  - `GET /api/auth/status` → 204 when fine; 401 `{ error: 'Unauthorized' }` for `signed-out`/`session-expired`; 409 `{ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' }` for `tesla-reconnect`. All with `Cache-Control: private, no-store`.

Logic: no `site_auth` cookie → `signed-out`; `getCurrentUser()` null → `session-expired`; `requireTesla` false → `null`; state null or `!has_refresh_token` or `requiresTeslaReconnect(state)` → `tesla-reconnect`; else `null`.

- [ ] **Step 1: Write failing tests** in `reauth.test.ts` (mock `next/headers`, `@/lib/auth-checks`, `@/lib/user-repo`):
  - `returns signed-out when there is no site_auth cookie`
  - `returns session-expired when the cookie fails DB validation` (`getCurrentUser` → null)
  - `returns tesla-reconnect when the user has no refresh token` (dev copy: `has_refresh_token: false, tesla_refresh_state: 'ready'`)
  - `returns tesla-reconnect when tesla_refresh_state is reconnect_required`
  - `returns null for a valid session with a usable connection`
  - `skips the Tesla check when requireTesla is false`
  And `route.test.ts`: 204 / 401 / 409 bodies and the `Cache-Control` header for each reason.
- [ ] **Step 2:** `npm test -- --run src/lib/reauth.test.ts src/app/api/auth/status` → FAIL (module not found).
- [ ] **Step 3:** Implement `reauth-reason.ts`, `reauth.ts`, `getTeslaConnectionState`, and the route (wrap with `observeRoute` like sibling routes).
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(web): resolve why a signed-in page needs sign-in`.

### Task 2: `SignInRequired` screen

**Files:**
- Create: `src/components/auth/SignInRequired.tsx`, `src/components/auth/SignInRequired.test.tsx`

**Interfaces:**
- Consumes: `ReauthReason` from `src/lib/reauth-reason.ts`.
- Produces: `export function SignInRequired(props: { reason: ReauthReason; callbackPath: string }): JSX.Element` — server- and client-renderable (no hooks, no `'use client'`). Renders inside `PageShell maxWidth="md"` a `SectionCard` with the title/body from Global Constraints, an `<a tabIndex={0} href="/login?callback=…">` wrapping `<Button renderAs="span">Sign in with Tesla</Button>`, and a `<form method="post" action="/logout">` with a `ui/Button type="submit" variant="outline">Sign out</Button>`. `role="alert"` is not used; the heading is an `h1`.

- [ ] **Step 1: Failing tests:** for each reason, renders the exact title and body; login href equals `/login?callback=%2Fsite%2Fabc%3Fview%3Dbill` for `callbackPath="/site/abc?view=bill"`; sign-out form posts to `/logout`; both controls reachable by role and name.
- [ ] **Step 2:** `npm test -- --run src/components/auth` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; also run `npm test -- --run src/app/contrast.test.ts src/components/keyboard-access.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat(web): add the sign-in-required screen`.

### Task 3: Client store, fetch interceptor and provider

**Files:**
- Create: `src/lib/auth-required-client.ts`, `src/lib/auth-required-client.test.ts`
- Create: `src/components/auth/AuthRequiredProvider.tsx` (`'use client'`), `src/components/auth/AuthRequiredProvider.test.tsx`
- Modify: `src/app/layout.tsx` (wrap the children inside `ToastProvider`, after `GlobalHeader`, with `<AuthRequiredProvider>`)
- Modify: `src/lib/use-visible-polling.ts` (`startVisiblePolling`'s `fire` wrapper returns early when `getAuthRequired()` is non-null)
- Modify: `src/components/HeaderLiveStats.tsx:374-383` (drop the `/login` redirect and the `redirectedToLogin` ref; on 401 just `return`)

**Interfaces:**
- Consumes: `ReauthReason`, `SignInRequired`.
- Produces (in `auth-required-client.ts`):
  - `reportAuthRequired(reason: ReauthReason): void` — first report wins; later ones ignored.
  - `getAuthRequired(): ReauthReason | null`
  - `subscribeAuthRequired(listener: () => void): () => void` (for `useSyncExternalStore`)
  - `async classifyAuthResponse(url: string, response: Response): Promise<ReauthReason | null>` — only for same-origin paths starting `/api/site/`, equal to `/api/sites` or `/api/auth/status`; 401 → `session-expired`; 409 whose `response.clone().json()` has `code === 'TESLA_CONNECTION_REQUIRED'` → `tesla-reconnect`; else null.
  - `installAuthFetchInterceptor(win: Window): () => void` — wraps `win.fetch` once (idempotent), reports classified responses, returns the original response untouched; returns an uninstall function.
  - `async checkAuthAfterFailure(): Promise<void>` — `fetch('/api/auth/status', { cache: 'no-store' })`, swallowing network errors (the interceptor reports).
  - `__resetAuthRequiredForTests(): void`.
- `AuthRequiredProvider({ children })`: installs the interceptor in `useEffect`; reads the store with `useSyncExternalStore`; when a reason is set renders `<SignInRequired reason={reason} callbackPath={location.pathname + location.search} />` instead of `children`.

- [ ] **Step 1: Failing tests** (`auth-required-client.test.ts`):
  - `classifies a 401 from /api/site/x/live as session-expired`
  - `classifies a 409 TESLA_CONNECTION_REQUIRED as tesla-reconnect`
  - `ignores a 409 with another code`
  - `ignores /api/announcements and cross-origin URLs`
  - `caller can still read body` (after interception, `await res.json()` works)
  - `reports once` (two 401s → listener called once, reason stays the first)
  - `polling skips ticks while auth is required` (`startVisiblePolling` with fake timers fires 0 times after a report)
  Provider test: renders children, then after a stubbed fetch returns 401 for `/api/site/a/live`, renders "Your session expired" and not the children.
- [ ] **Step 2:** `npm test -- --run src/lib/auth-required-client.test.ts src/components/auth src/lib/use-visible-polling` → FAIL.
- [ ] **Step 3:** Implement; edit layout, polling, HeaderLiveStats.
- [ ] **Step 4:** Same command plus `src/components/HeaderLiveStats` and `src/app/layout.test.ts` → PASS (update their expectations if they asserted the old `/login` redirect).
- [ ] **Step 5:** Commit `feat(web): swap to sign-in screen when a request finds the session gone`.

### Task 4: Settings forms probe after a failed server action

**Files:**
- Modify: `src/components/BillingStartDayForm.tsx`, `src/components/SankeyRendererForm.tsx`, `src/components/SiteSetup.tsx`, `src/components/TimezoneDisplayForm.tsx`
- Test: extend each form's existing test, or add `src/components/settings-auth-probe.test.tsx`

**Interfaces:** Consumes `checkAuthAfterFailure()`.

- [ ] **Step 1: Failing test:** when the injected/mocked action rejects, `checkAuthAfterFailure` is called once (mock `@/lib/auth-required-client`); existing error UI still shows.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** In each form's action `catch`, add `void checkAuthAfterFailure();`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(web): check sign-in state when a settings save fails`.

### Task 5: Server pages render the screen

**Files (modify, each with its existing test or a new `page.test.ts(x)` beside it):**
- `src/app/site/[id]/page.tsx` — call `resolveReauthReason()` before `loadSitePageData`; replace the `auth-failure` branch with `<SignInRequired reason="tesla-reconnect" …>`. Keep the `reconnectRequired` banner (admin-on-broken-site case). `callbackPath` = `/site/${id}` plus the page's own search params serialized with `URLSearchParams`.
- `src/app/site/[id]/live/page.tsx`, `src/app/site/[id]/usage/page.tsx` — reason check first, replacing the `getCurrentUser()` → `redirect('/login…')` branches. "Access denied" remains for a null reason without site access.
- `src/app/page.tsx` — cookie present and reason non-null → screen (replaces `redirect('/login')`); no cookie → existing landing unchanged.
- `src/app/products/page.tsx`, `src/app/profile/page.tsx` — replace their `redirect('/login')` branches.
- `src/app/admin/page.tsx` — reason check before `isUserAdmin`.
- `src/app/account-delete/page.tsx` — `resolveReauthReason({ requireTesla: false })`.

- [ ] **Step 1: Failing tests:** for `/site/[id]`, `/site/[id]/live`, `/site/[id]/usage`: each reason renders `SignInRequired` with that reason and the right `callbackPath` (e.g. `/site/abc?view=bill`) and does not call `redirect`; valid session without access still renders "Access denied". `/account-delete` with `tesla-reconnect` state renders the delete page (mock asserts `requireTesla: false`). `/` with no cookie still renders the landing.
- [ ] **Step 2:** `npm test -- --run src/app` → new tests FAIL.
- [ ] **Step 3:** Implement page changes.
- [ ] **Step 4:** `npm test -- --run src/app` → PASS.
- [ ] **Step 5:** Commit `feat(web): show one sign-in screen on every signed-in page`.

### Task 6: Docs and full verification

**Files:**
- Modify: `Authentication.md` (repo root) — section 3: pages and client requests route session/Tesla failures to the single sign-in screen; list `/api/auth/status`.
- Modify: `TODO.md` only if something is deferred.

- [ ] **Step 1:** Update docs.
- [ ] **Step 2:** From `cmd/next-app`: `npm run lint && npm run typecheck && npm test -- --run && npm run build` → all pass, zero warnings fixed.
- [ ] **Step 3:** Manual check on `npm run dev:agent` (port 5174) against the Dev DB (Tesla tokens scrubbed): `/site/<id>` shows "Reconnect Tesla"; clearing `site_auth` while on a site page shows "Your session expired" within one poll.
- [ ] **Step 4:** Commit `docs: describe the unified web sign-in screen`; push branch; open draft PR.
