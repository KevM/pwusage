# Web: unified sign-in-required screen

Date: 2026-12-01 · Status: draft for approval

## Intent

When the web app finds it can't act for the user — the `site_auth` session is missing, expired or
revoked, **or** the user's Tesla connection needs reconnecting — every signed-in surface shows the
same full-screen "sign in again" view, like the iOS `SignInView`. Today each page improvises
(redirect to `/login`, an "Access denied" card, a bare Reconnect alert, an inline banner over stale
data, or a silent jump to Tesla from `HeaderLiveStats`), so the experience depends on where you are.
This is most visible on dev, where the database copy scrubs every Tesla token, but it applies to
production equally.

Why Tesla reconnect is a takeover rather than a banner: almost nothing in the app works without Tesla
access, so the fastest path back to a working app is the right default (user, 2026-12-01).

## Goals

- One screen, one copy, one action for "you need to sign in again", whatever the cause.
- Caught both on page load (server) and mid-visit (a client fetch, poll or server action gets 401 or
  the Tesla-reconnect code).
- After signing in, the user lands back on the page they were on.

## Non-goals

- No change to session/JWT lifetime, refresh rules, or Tesla refresh coordination.
- No change to the iOS app or mobile API contract (`MobileLiveContract.swift` untouched).
- Public pages (`/about`, `/news`, `/privacy`, `/support`, `/products` marketing, TRMNL install) are
  unaffected; the signed-out home page keeps its existing landing/login screen.

## Anti-goals

- A login loop: if Tesla sign-in fails, the user must see the screen with the error, not bounce.
- Hiding real authorization failures: a valid, connected user opening a site they don't belong to
  still gets "Access denied", not "sign in".
- Extra per-request DB work in `proxy.ts`.

## Approaches considered

- **A. Shared screen + server helper + client fetch handling (chosen).** Pages call one helper that
  renders the screen; a client-side handler swaps the page to the same screen on 401 /
  `TESLA_CONNECTION_REQUIRED`. Covers load and mid-visit, no per-request cost.
- B. Gate in `proxy.ts` with a redirect to `/reauth`. Adds a DB lookup to every navigation (egress is
  the watched budget) and still misses mid-visit expiry.
- C. Redirect everything straight to `/login`. No explanation, loops on Tesla failure, unlike iOS.

## Design

### States

`resolveReauthReason()` (server, `src/lib/`) returns one of:

- `null` — session valid and the signed-in user's own Tesla connection is usable.
- `'signed-out'` — no `site_auth` cookie at all (copy: "Sign in to continue.").
- `'session-expired'` — `site_auth` present but it fails `validateSessionAgainstAuthState` (expired,
  revoked `sv`, inactive user, predates account).
- `'tesla-reconnect'` — session valid but the **signed-in user's** tokens are missing or
  `requiresTeslaReconnect()` is true.

Uses the existing `resolveAuth()` cache plus one read of the user's token state (already read on
these pages today via `getSiteConnectionTokens`), so no new per-request cost.

### Screen

`SignInRequired` component (`src/components/auth/`), full-page within `PageShell`, Tailwind theme
vars, keyboard accessible, copy per `docs/voice-and-terms.md`:

- session-expired: "Your session expired. Sign in to continue." (matches iOS)
- tesla-reconnect: "Reconnect Tesla to continue." with a one-line why.
- Primary action: **Sign in with Tesla** → `/login?callback=<current path+query>` via full document
  navigation (OAuth starts in a route handler). Secondary: **Sign out** (`/logout`).
- Never redirects on its own, so a failed Tesla sign-in cannot loop.

### Server side

`resolveReauthReason()` is checked first by every signed-in server page — `/` (cookie present),
`/site/[id]` (all tabs), `/site/[id]/live`, `/site/[id]/usage`, `/products`, `/profile`, `/admin`,
and `/account-delete` (session only: deleting an account must not need Tesla). `/no-sites`,
`/oauth/authorize` and `/trmnl/manage` keep their own flows. If a reason is present the page returns `<SignInRequired>`
instead of its content. It replaces:

- the `auth-failure` alert in `site/[id]/page.tsx` (the site-connection banner stays only for an
  admin viewing a site whose connection is broken while their own is fine);
- `redirect('/login…')` in `site/[id]/live/page.tsx` and similar;
- "Unauthorized / Access denied" shown when the cause was really an invalid session.

"Access denied" remains only for a valid, connected session without site access.

### Client side

- `src/lib/auth-required-client.ts`: a tiny store (`reportAuthRequired`, `getAuthRequired`,
  `subscribeAuthRequired`) and `classifyAuthResponse(url, res)` — 401 → `session-expired`, 409 with
  `code: 'TESLA_CONNECTION_REQUIRED'` (the code API routes already return) → `tesla-reconnect` — for
  same-origin `/api/site/`, `/api/sites` and `/api/auth/status` only, so public pages (news icon,
  announcements) never trigger it.
- An `AuthRequiredProvider` in the root layout installs one `window.fetch` interceptor that feeds the
  store, and renders `SignInRequired` in place of the page once a reason is reported. Builder call:
  an interceptor rather than a wrapper, so all ~16 fetching components and future ones are covered
  without touching each. `startVisiblePolling` skips ticks while a reason is set.
- `HeaderLiveStats`' own `/login` redirect is removed.
- Server actions can't be inspected that way (errors are redacted in production). A new
  `GET /api/auth/status` answers 204 / 401 / 409 `TESLA_CONNECTION_REQUIRED`; the four settings
  forms call `checkAuthAfterFailure()` (fetches it) when an action throws, and the interceptor does
  the rest.

## Constraints

- Strict TypeScript, no `any`; Tailwind theme vars; `ui/Button` with `tabIndex`; 4.5:1 contrast.
- `Authentication.md` updated (section 3/4) to describe the single behaviour.
- TDD: failing tests first for `resolveReauthReason`, `isAuthRequiredResponse`, the page swaps and
  the provider.

## Left to the builder

- Exact component and file names; whether `apiFetch` wraps or replaces existing per-feature clients.
- Whether pages call the helper directly or via a shared signed-in layout for `/site/[id]`.
- How TRMNL manage and OAuth consent pages fit (they have their own flows; keep their behaviour when
  in doubt and note it).
