# Authentication and Authorization Review

This document describes the current authentication and authorization workflows in `cmd/next-app` for:
- Site login against Tesla Fleet API
- Trmnl plugin installation, rendering, and management

It is a code-driven review of current behavior on the current branch, not an aspirational design.

The [registration pause](docs/operations/incident-response.md#emergency-controls) applies to actual inserts into `User`. The database raises `GS001` after an insert so returning Tesla users can still take the conflict-update path. Email and Tesla callbacks decline new accounts without issuing a session. Existing sessions remain valid.

## Scope and Sources

Primary implementation files:
- `cmd/next-app/src/app/login/route.ts`
- `cmd/next-app/src/app/auth/tesla-callback/route.ts`
- `cmd/next-app/src/lib/auth-jwt.ts`
- `cmd/next-app/src/lib/auth-checks.ts`
- `cmd/next-app/src/lib/site-service.ts`
- `cmd/next-app/src/lib/tesla-client.ts`
- `cmd/next-app/src/lib/energy-repo.ts`
- `cmd/next-app/src/app/api/trmnl/setup/route.ts`
- `cmd/next-app/src/app/api/trmnl/manage/route.ts`
- `cmd/next-app/src/app/api/trmnl/markup/route.ts`
- `cmd/next-app/src/app/api/trmnl/webhook/route.ts`
- `cmd/next-app/src/app/api/trmnl/uninstall/route.ts`
- `cmd/next-app/src/lib/trmnl-auth.ts`
- `cmd/next-app/src/lib/trmnl-service.ts`

Reviewed on: February 16, 2026.

## Identity and Secrets Model

### Authentication key isolation

Use a distinct random `AUTH_SECRET` for Development, Preview and Production. Keep each Vercel entry scoped to one environment. Local processes against Dev should use their own key. Never copy the production value into test fixtures or a local development file. Vitest overrides inherited values with a synthetic key.

Session signatures, email challenge hashes and OAuth consent tokens require a configured key. Missing, blank and legacy default keys fail when used. Rotation invalidates existing sessions and pending challenges in the affected environment. Users must sign in again, request fresh codes and restart consent. Diagnostic pseudonyms also change. Tesla token encryption and cron authorization use separate keys.

After a change, rebuild the affected deployments, check every alias and restart local servers. Review older deployment URLs and rollback builds because they can retain historical keys. Changing Preview alone does not invalidate previously distributed copies of the production secret. Schedule a production cutover with a sign-in notice and verify web and mobile login afterward.

Three auth artifacts are used for different concerns:

1. `site_auth` cookie (HTTP-only JWT)
- Purpose: app session and site authorization.
- Claims: `sub` (user id), `sites` (authorized site ids), `roles`.
- Created during Tesla OAuth callback.

2. Tesla tokens in DB (`User.access_token`, `User.refresh_token`)
- Purpose: backend calls to Tesla Fleet API.
- Not set in browser cookies in the current callback flow.
- Resolved server-side from `sub`/site ownership.
- Encrypted at rest (see "Tesla token encryption" below). Read and write them only
  through the repos (`UserRepo`, `SiteRepo`, `TeslaTokenRepo`), never with raw SQL.

3. Trmnl installation token (`TrmnlInstallation.access_token`)
- Purpose: verify plugin/device calls (markup and uninstall).
- Scoped to a Trmnl installation UUID.

## Workflow 1: Site Login via Tesla OAuth

### 1. Login entry
Route: `GET /login`
- Production login requests on another origin redirect to `https://pwusage.fm.rodeo`
  before writing cookies. Production OAuth callbacks use that same fixed origin.
  Preview/local environments retain their configured origin.
- Ignores speculative prefetch requests without issuing cookies or starting OAuth.
  Login links and client redirects use full document navigation.
- Generates a `v2.<random>` OAuth state and a random nonce. Stores each attempt in
  its own host-only, HttpOnly, SameSite=Lax cookie (`auth_attempt_<random>`), with
  Secure on HTTPS and a 10-minute lifetime. The cookie contains the nonce,
  optional return destination, that attempt's mobile PKCE/handoff metadata, and the
  Tesla app it consents through (`teslaApp`, from `TESLA_CONSENT_APP`; unset means
  `tesla:pwusage`). The authorize URL uses that app's client id. A missing client
  id or an unknown app name answers "Server misconfigured" (`login_unavailable` for
  mobile) before any cookie is written.
- Multiple tabs can start and finish independent attempts in either order. New
  attempts never overwrite or clear an existing attempt. Eight pending cookies
  prevent further starts until one finishes or expires (a browser-local bound,
  not a server-side rate limiter or an atomic limit across concurrent requests).
- Redirects to Tesla authorize endpoint with required scopes.

Requested Fleet API scopes (`src/app/login/route.ts`): `openid`, `energy_device_data`,
`offline_access`, `user_data`, `energy_cmds`.

Energy scope split (read vs. write):
- `energy_device_data` ("Energy Product Information") — **read-only**: history, live
  status, `site_info`, tariff. Powers all current dashboard/Trmnl features.
- `energy_cmds` ("Energy Product Commands") — **write commands**: backup reserve
  (`POST /api/1/energy_sites/{id}/backup`), storm mode, off-grid reserve, operation mode.

A requested scope is only granted if it is also enabled for the app's domain in the
Tesla developer dashboard; Tesla silently drops scopes the app isn't registered for.
Scope additions are picked up by sending the user through `/authorize` with
`prompt_missing_scopes=true`. This replaced a long-standing `prompt=login`
parameter, which forced a full Tesla re-authentication on **every** login even
when nothing had changed. Tesla prompts only for scopes the user has not
already granted, so an unchanged login is silent.

A newly-granted scope still requires a fresh authorize redirect: our existing
refresh tokens are not retroactively upgraded. That is our token handling, not a
claim about Tesla internals — do not word it as if it were.

### 2. OAuth callback processing
Route: `GET /auth/tesla-callback`
- Validates `code` and `state`.
- For v2 state, requires the matching, unexpired attempt cookie. Never borrows
  legacy cookies or another attempt's mobile state. Clears only the matching
  attempt cookie, including on errors or Tesla denial. A missing state cannot
  identify an attempt; unrelated attempts remain untouched until expiry.
- Retains the old `auth_state`/`auth_nonce`/mobile-cookie reader for legacy logins
  already in flight during deployment. New logins never write those shared cookies.
- Verifies `state` against the saved attempt and then checks the ID-token nonce.
- Exchanges authorization code for Tesla tokens, using the credentials and ID-token
  audience of the attempt's Tesla app (an attempt without `teslaApp` is the original
  `tesla:pwusage` app); the connection is stored with that app as `connection_client`.
  The exchange `audience` is the documented Fleet host
  (`DEFAULT_FLEET_BASE_URL`), not an environment variable. Refresh grants omit
  `audience`; they send `client_id`, `client_secret`, `refresh_token`, and scope.
- Decodes `id_token` and validates `nonce`.

User and site provisioning:
- Builds stable user id from ID token `sub` (fallback email), and binds the
  login to that Tesla subject (see "Email uniqueness" below): an account keyed
  by a different subject is never adopted, even when the email matches.
- Looks up whether the `User` row already exists. A **new** account has its
  Fleet products fetched first: if the list loads but holds no energy product,
  nothing is stored (no `User` row, no tokens, no session) and the web callback
  redirects to `/no-sites?reason=no-products` (the native app gets `no_sites`).
  Existing users are always stored, so one who lost every product (for example
  after a change of ownership) can still sign in and manage or delete the
  account. A failed Fleet lookup is not "no products": the account is stored so
  the rotated refresh token survives, and the result is `fleet-api-failed`.
  The never-stored Tesla grant is simply dropped; nothing else depends on it.
- Upserts `User` row with Tesla tokens.
- Calls Tesla `getProducts()` (once; reused from the new-account check) and ensures each energy site exists.
- Links each site to the user (`Site.user_id`).
- Persists latest Tesla tokens on user.

Session issuance:
- Signs `site_auth` JWT with `sites`, `roles`, `sub`, and `sv` (the user's
  `session_version`) and a random `sid` retained across refreshes. Fresh logins (web callback and mobile exchange) stamp the
  current DB value so a login after a sign-out-everywhere bump is not treated as
  a revoked session.
- Sets `site_auth` cookie.
- Clears only this attempt's one-time cookie (legacy callbacks clear legacy cookies).
- Redirects to saved callback (or `/`).

Important implementation note:
- `auth-checks.ts` treats `site_auth` as a cache only: after verifying the JWT
  it resolves active status, `session_version`, roles, and site memberships from
  the DB on every request. Stale `sites`/`roles` claims cannot outlive the DB
  state they were derived from. Legacy `access_token` cookie fallback was removed.

Login diagnostics:
- `tesla.sign-in.started` and `tesla.sign-in.callback` share an independent,
  non-secret `loginId` and report the login kind, pending count or attempt age.
- `tesla.sign-in.continuity-rejected` distinguishes missing, invalid/expired,
  and legacy-mismatched cookies. Hostnames are logged without URLs or queries.
- `tesla.sign-in.result` carries `outcome`, plus `reason` (`region`, `upstream`
  or `sites`) for `fleet-api-failed` and `statusCode` for `token-exchange-failed`.
  The step that failed has its own event: `tesla.sign-in.products-failed`,
  `tesla.sign-in.membership-sync-failed` and `tesla.sign-in.site-assign-failed`
  (with `siteId`) carry `errorName`, `errorCode`, `constraint` and `errorStatus`
  from `errorFields()`, never the error message. `tesla.sign-in.no-energy-products-not-stored` (a new product-less account was not stored), `tesla.sign-in.no-sites` and
  `tesla.sign-in.sites-resolved` report `productCount`, `importableCount`,
  `resolvedCount` and which path ran (`membershipEnabled`). All use the hashed
  `accountId`.
- State, nonce, authorization codes, PKCE values, cookie contents, and return
  destinations are never included in these events. `requestId` still correlates
  events within one request; `loginId` correlates the two requests for an attempt.
- Cookies are browser continuity checks, not an atomic server-side replay ledger.
  Tesla's authorization code and the database-backed mobile handoff keep their
  existing one-use checks.

### ID token signature verification

Tesla publishes two OIDC issuers, and each serves a **different** signing key
set:

| Issuer | JWKS |
| --- | --- |
| `https://auth.tesla.com/oauth2/v3/nts` | `/oauth2/v3/discovery/thirdparty/keys` |
| `https://auth.tesla.com/oauth2/v3` | `/oauth2/v3/discovery/keys` |

Tesla issues `/nts` tokens. We resolve the JWKS URI from the token issuer's own
discovery document and cache it for **one hour**. Each issuer has its own
JWKS client. Concurrent logins share discovery for that issuer, and expiry
triggers rediscovery without discarding the key cache unless the URI changes.
On a discovery failure the
resolution order is: a previously cached URI first, then a fallback keyed by the
token's issuer. The fallback defaults to the `/nts` URI for an issuer outside the
map — unreachable today, because both allowed issuers are in it and
`verifyTeslaIdToken` rejects anything else before key lookup.

Key lookup is delegated entirely to `jwks-rsa`, which memoizes per `kid` and
already refetches the full key set on an unknown `kid`, rate-limited. **Do not
add a manual JWKS refetch** — it would bypass the rate limiter and can only ever
look at the cached URI.

Attempts to validate the well-known key set directly have run into the published
keys and issued-token `kid`s being out of sync. Do not revive that approach
without a reproduced live mismatch and the revisit evidence recorded in
`TODO.md`.

The key cache is fresh for **10 minutes**, with a further **60 minutes** of
stale-serving tolerance while the JWKS endpoint is unreachable. That 70-minute
total is a deliberate bound on how long we will verify against a key set we
cannot currently refresh, not an accident of configuration; stale use is logged
loudly.

There is a degraded path (`tesla-auth-service.ts`) that completes login when
`jwks-rsa` reports `SigningKeyNotFoundError`: it bypasses signature verification
and validates the claims plus an authenticated TLS `getUserInfo` call instead.
An unreachable or rate-limited endpoint must never map to that error; those fail
closed as `invalid-id-token`.

One correction to the stronger reading of that rule: `SigningKeyNotFoundError` is
thrown from **two** sites, not one. The first ("Unable to find a signing key that
matches '\<kid\>'") is the intended case — the authoritative key set was fetched
successfully and did not contain the key. The second ("No KID specified and JWKS
endpoint returned more than 1 key") means only that the token's JOSE header
carried no `kid`, so no key could be selected; it says nothing about the key set
at all. Both map to the same error and therefore to the same bypass, which is
acceptable **only while** the second is unreachable. It is today, because the
`id_token` is minted by Tesla over TLS during a real authorization-code exchange,
so an attacker cannot strip its `kid` — but that is a property of a distant code
path, not a local invariant. It is tracked for narrowing in `TODO.md`.

### Token endpoint hosts

Tesla's documented server token host is
`https://fleet-auth.prd.vn.cloud.tesla.com`. Authorization-code exchange retains
fallback to `auth.tesla.com` on transport failure or 5xx. Both apps use the same
hosts; only the client credentials differ. Refresh exchange does
**not** fall back or replay after invoking fetch: a lost response, 5xx, redirect,
or malformed/truncated success may conceal a consumed grant. Redirects remain
manual so secrets cannot be forwarded to a response-selected origin.

### Regional partner registration

Each account is served from one regional Fleet host (`src/lib/tesla-region.ts`), and
the application must be registered as a partner on every host it calls. A host
where it isn't answers 412 "Unregistered account" to every account in that region
(Dec 2026: the EU host, seen as `site.member.reconcile-failed` with
`errorStatus` 412 at `phase: products`). Register once per region with
`npx tsx scripts/register-tesla-partner.ts --region eu --domain <app domain>`; it
uses a client-credentials partner token for that host and needs the app's public key
at `/.well-known/appspecific/com.tesla.3p.public-key.pem`. The EU host was
registered on 2026-12-12.

Each Tesla app is registered separately, on its own domain. `--app
tesla:pwusage|tesla:gridsquirrel` (default `tesla:pwusage`) picks the app and reads
its credentials from the registry (`src/lib/tesla-apps.ts`), not from the old
`TESLA_CLIENT_ID`/`TESLA_CLIENT_SECRET`. Launch step for Grid Squirrel, once
`gridsquirrel.app` serves its key: run
`npx tsx scripts/register-tesla-partner.ts --app tesla:gridsquirrel --region na --domain gridsquirrel.app`,
then the same with `--region eu`. Done 2026-12-15 (both register 200). Until the launch, Cloudflare passes only
`/.well-known/appspecific/` (and ACME) on `gridsquirrel.app` through to Vercel and 302s the rest to `pwusage.fm.rodeo`.

### Two Tesla apps

The registry in `src/lib/tesla-apps.ts` selects credentials by deployment and
connection. Only `VERCEL_ENV=production` uses the production column. Preview,
development, local builds and scripts with no deployment setting use Dev. A
missing value never falls back to the other column.

| Connection | Dev and Preview | Production |
| --- | --- | --- |
| `tesla:pwusage` | `DEV_TESLA_CLIENT_ID` / `DEV_TESLA_CLIENT_SECRET` | `PUBLIC_TESLA_OAUTH_CLIENT_ID` / `TESLA_OAUTH_SECRET` |
| `tesla:gridsquirrel` | `DEV_TESLA_GRIDSQUIRREL_CLIENT_ID` / `DEV_TESLA_GRIDSQUIRREL_SECRET` | `TESLA_GRIDSQUIRREL_CLIENT_ID` / `TESLA_GRIDSQUIRREL_SECRET` |

**Cutover**

1. Use a separate Tesla registration for Dev. Configure its callback URLs,
   serve its public key on its registration domain and complete partner registration
   in each region. Use `beta.gridsquirrel.app` for Dev. Verify its well-known URL serves the Dev
   PEM without a login or redirect before registering.
   The registration script uses the same table. Run production registrations
   only in a trusted production environment with `VERCEL_ENV=production`.
2. Set the Dev pair for the chosen consent app before deploying Preview
   (beta uses `tesla:gridsquirrel`). Restrict production variables to Production.
   Remove production credentials from local files, sandbox settings and preview
   overrides. Redeploy affected environments. Variable selection cannot protect
   a secret that is still present in the process.
3. Reconnect Dev accounts when changing the registration behind a connection.
   Keep Dev and production databases separate. Verify sign-in and refresh in
   each environment. Production keeps its existing variable names and connections.
4. Treat an exposed registration separately. Moving a secret between variables
   leaves it valid. Move consent to a clean registration, reconnect affected
   accounts and retire the exposed registration with Tesla. Follow the domain
   constraints below before changing production consent.

- **Consent app.** `TESLA_CONSENT_APP` chooses the app new logins consent through;
  unset means `tesla:pwusage`. An unknown value is a misconfiguration error.
- **`"User".connection_client`.** Every Tesla login stamps the user's row with the
  app of that login attempt. Rows from before the column belong to `tesla:pwusage`.
- **Refresh.** A refresh uses the credentials of the app in the row's
  `connection_client`, never the current consent app, because a refresh token only
  works with the client that issued it. A `TeslaClient` without a refresh lease
  handler does not refresh at all.
- **Production flip.** Production `TESLA_CONSENT_APP=tesla:gridsquirrel` ships
  together with the canonical-origin move to `gridsquirrel.app` (launch plan), never
  alone: `teslaLoginBaseUrl()` always sends production callbacks to the old origin,
  which is not a registered redirect URI on the new app. Until then production stays
  on `tesla:pwusage`.
- **Migration is lazy.** Changing `TESLA_CONSENT_APP` moves nobody. A user switches
  apps only by signing in again, which replaces the connection and the stamp together.
- **Public key by host.** `/.well-known/appspecific/com.tesla.3p.public-key.pem`
  answers by `Host`: `pwusage.fm.rodeo` serves the pwusage key, `gridsquirrel.app`
  serves the production Grid Squirrel key, `beta.gridsquirrel.app` serves the Dev
  key, and any other host is a 404. Keys live as string modules in `src/lib/tesla-public-keys/` and are
  mapped in `teslaPublicKeyPem` (`src/lib/tesla-public-keys.ts`).
- **Identity check (step 0).** Done on beta on 2026-12-14: Tesla gives an account the same
  `sub` in both apps, so a new-app login lands in the existing account. Had it differed,
  `mayAdoptAccountByEmail` / `reconcileAccount` (`src/lib/tesla-auth-service.ts`) would
  refuse it as an identity conflict. `scripts/compare-tesla-identity.ts` still compares two
  ID tokens (`sub equal`, `email equal`, never the values) if this needs rechecking. See `DesignDecisions.md`
  "Two Tesla apps, lazy migration".

Refresh classification uses HTTP status and allowlisted OAuth codes, never
message substrings or arbitrary response text. Only 400/401 `invalid_grant` or
`login_required` confirms credential rejection. Client configuration codes such
as `invalid_client` and `unauthorized_client` are separate. Bare 401 and ambiguous
responses require reconnect without claiming Tesla revoked permission.

### Email uniqueness

The address Tesla supplies at sign-in is stored in `User.tesla_email` and is
unique case-insensitively (index `idx_user_tesla_email_lower` on
`LOWER(tesla_email)`). `User.email` holds only an address the person confirmed
(with `email_verified_at`); Tesla sign-in and TRMNL never write it. Places that
show an address use `COALESCE(email, tesla_email)`. `idx_user_email_lower`
keeps confirmed addresses unique.

Both OAuth paths (verified and degraded) reconcile logins to an existing
account by Tesla email before upserting, and the upsert retries once on a unique
violation to handle concurrent first logins. This prevents the account
splitting that previously occurred when the degraded path keyed a User row by
email and a later verified login keyed a second row by Tesla `sub`.

Reconciliation is bound to the Tesla subject. `User.tesla_subject` (unique,
migration `20261118193518`) records the Tesla ID-token `sub` an account belongs
to; the migration backfills it from every subject-keyed id (ids without `@`).

A login's subject is **trusted** only when the ID-token signature verified, or,
on the unknown-signing-key path, when Fleet user info confirmed it (`sub`/`id`
or `vault_uuid`). An unconfirmed `sub` is never used to find, adopt or bind an
account. The ordinary lookup, the unknown-signing-key path and the
unique-violation retry all resolve the account the same way
(`reconcileAccount` / `mayAdoptAccountByEmail` in `tesla-auth-service.ts`):
- The account bound to the trusted subject wins, even if the Tesla email changed.
- Otherwise the account that owns the email is adopted only by a login with a
  trusted subject, and only if it is unbound and either a legacy row keyed by an
  email address (its id contains `@`; a Tesla `sub` never does), which is the
  intended migration of pre-fix accounts, or a row keyed by that same subject.
- A login without a trusted subject never adopts or writes an existing account,
  bound or not (an email alone cannot prove which Tesla account a row belongs
  to). It may only create a new account, which stays unbound until a trusted
  login binds it.
- `UserRepo.upsertOnTeslaAuth` enforces the same rules in the statement that
  writes the credentials: an unbound row takes the trusted subject, a bound row
  accepts only its own subject, and a login without a trusted subject can only
  insert a new row. So a legacy account is bound to the first trusted subject
  that migrates it, and every later login must present that subject.
- Anything else is two distinct Tesla subjects sharing an email (or a login that
  cannot prove its subject). The login fails closed with `identity-conflict`
  before any write: no credentials stored, no memberships or sites changed, no
  session or mobile handoff issued. The web callback answers 409; the native app
  receives `error=account_conflict`. The event `tesla.sign-in.identity-conflict`
  carries hashed ids of both accounts, the stage (`lookup`, `unique-retry` or
  `bind`) and whether the subject was trusted. Resolving such a conflict is a
  manual admin task.

Consequence: while Tesla's signing key is unknown and Fleet user info does not
confirm the `sub`, no existing account can sign in (it fails closed with
`identity-conflict`); only a brand-new account can be created. Existing users
sign in again normally once the signature verifies.


### 3. Runtime authorization checks

Common checks (all DB-derived after JWT verification via `validateSessionAgainstAuthState`):
- `verifySiteAccess(siteId)` in `auth-checks.ts`: verifies the `site_auth` JWT,
  then checks the user is active, that the token's `sv` is not behind the DB
  `session_version`, that `orig_iat` does not predate account creation
  (`tokenPredatesAccount`), and authorizes against DB site memberships and roles.
- `SiteService.getAuthorizedSites()` and `SiteService.validateSiteAccess(siteId)`:
  apply the same `validateSessionAgainstAuthState` checks (including
  `tokenPredatesAccount`), then Tesla API fallback if client exists.

Protected surfaces include:
- Site pages (`/site/[id]`)
- Server actions for settings updates
- API routes like `/api/hourly-data`, `/api/site/[id]/power`, `/api/site/[id]/analysis`

#### Sign-in screen for failed session or Tesla checks

`resolveReauthReason()` (`cmd/next-app/src/lib/reauth.ts`) returns why a signed-in
page cannot run, or `null`:
- `signed-out`: no `site_auth` cookie.
- `session-expired`: the cookie no longer resolves to an active session.
- `tesla-reconnect`: no Tesla refresh token, or the connection needs reconnecting.
  Calls with `requireTesla: false` skip this check.

These pages render the shared `SignInRequired` screen for a reason instead of
redirecting to login: `/`, `/site/[id]`, `/site/[id]/live`, `/site/[id]/usage`,
`/products`, `/profile`, `/admin`, and `/account-delete` (session-only, so a
Tesla reconnect prompt does not block account deletion). A site page also shows it
when a healthy viewer's own Tesla connection fails during a render.

`GET /api/auth/status` (`cmd/next-app/src/app/api/auth/status/route.ts`) runs the
same check and answers 204 when the session and Tesla connection are good, 401 for
`signed-out` or `session-expired` (the body carries `reason` so the client can tell them apart), and 409 `TESLA_CONNECTION_REQUIRED` for
`tesla-reconnect`. Responses are `Cache-Control: private, no-store`.

The client provider (`cmd/next-app/src/components/auth/AuthRequiredProvider.tsx`,
logic in `cmd/next-app/src/lib/auth-required-client.ts`) wraps `window.fetch` for the
current page, but only on signed-in gated pages (`/`, `/site/*`, `/products`, `/profile`, `/admin`, `/account-delete`; `isAuthGatedPath`). Pages with their own flows (`/trmnl/*`, `/oauth/authorize`, `/no-sites`, `/continue`) and public pages are never intercepted. When a `/api/site/*` or `/api/sites` request returns 401, 403 (with
`Unauthorized`), or 409 with code `TESLA_CONNECTION_REQUIRED` or error `needs_reauth`, it probes `/api/auth/status` once and swaps the page to
`SignInRequired` only if that probe confirms a reason. A healthy (204) probe is remembered for 60 seconds per page visit. A site API failure without
an auth signal leaves the page and its error message in place.

### 4. Session refresh behavior

Middleware/proxy (`src/proxy.ts`):
- On each request with `site_auth`, checks token expiry window.
- If near expiry, re-signs and resets `site_auth` cookie (sliding session,
  7-day expiry with a 90-day absolute cap from `orig_iat`).
- Verification enforces the cap on every request, and refreshed JWTs expire no
  later than the cap. Older tokens without `orig_iat` use their `iat`; tokens
  without a usable issuance time are rejected.
- Refresh re-derives roles and sites from the DB and refuses to refresh when:
  - the user is missing or not active, or
  - the token's `sv` is behind the DB `session_version` (revoked by
    sign-out-everywhere). Re-stamping the new `sv` here would auto-un-revoke a
    stolen session, so refusal is permanent until re-auth.
- Tokens without `sv` (legacy) are treated as `sv: 0`: they refresh and migrate
  to the current DB version only while the DB version is still 0.

Tesla token encryption:
- `User.access_token` and `User.refresh_token` are stored as
  `enc:v1:<keyId>:<iv>:<ciphertext+tag>` (AES-256-GCM, AAD `User:<column>:<userId>`),
  so a value cannot be replayed into another row or column. Implementation:
  `cmd/next-app/src/lib/token-crypto.ts`.
- Keys come from environment variables, not the database, so database access or a
  backup alone cannot decrypt: `TOKEN_ENCRYPTION_KEYS` (`id:base64,id:base64`, 32-byte
  keys, **first is active**) and `TOKEN_FINGERPRINT_KEY` (separate 32-byte base64 key).
  Both are required wherever tokens are written. Generate with
  `openssl rand -base64 32`.
- Rotating encryption keys: see "Rotating `TOKEN_ENCRYPTION_KEYS`" below.
- `TOKEN_ENCRYPTION_KEYS` values must be canonical base64 of 32 bytes; surrounding
  whitespace or quotes are tolerated, typos are rejected.
- Reads decrypt, and pass legacy plaintext through so deploying before the backfill is
  safe. Writes always encrypt. The backfill `scripts/encrypt-tesla-tokens.ts` is
  idempotent and guarded by the exact old values, so a concurrent rotation wins.
- Random-IV ciphertext cannot be compared, so the refresh compare-and-swap uses
  `User.refresh_token_fp` (HMAC-SHA256 of the refresh token). See `DesignDecisions.md`.
- Calendar subscription URLs (`SiteCalendarSubscription.encrypted_url`) share these keys, with
  AAD `Secret:SiteCalendarSubscription:url:<id>` and no plaintext fallback.
- TRMNL installation tokens share these keys. Follow the [TRMNL backfill and rotation steps](#workflow-2-trmnl-install-and-configuration) before retiring old keys.

Rotating `TOKEN_ENCRYPTION_KEYS` (runbook; example `k2` to `k3`):

Production and Preview/beta have separate keys; repeat per environment. Vercel never
shows a sensitive value again, so **save every key in 1Password before sending it to
Vercel** and use a new key id each time (a reused id makes a lost key look like a
corrupt ciphertext).

1. Generate: `NEW=$(openssl rand -base64 32)`; save `k3:$NEW` in 1Password.
2. Prepend, keeping the old key so existing rows still decrypt:
   `vercel env rm TOKEN_ENCRYPTION_KEYS production --yes`, then
   `printf 'k3:%s,k2:%s' "$NEW" "<old key>" | vercel env add TOKEN_ENCRYPTION_KEYS production --sensitive`.
   Deploy and wait until it is live (new writes now use `k3`). **Env var changes apply only
   to new deployments, and saving the variable does not deploy.** Confirm the new
   deployment id is actually serving (Vercel shows it Ready and Current, and Axiom shows
   events from its id) before step 3. The backfill writes `k3` rows; a deployment still
   running without `k3` cannot read them, and every Tesla token read fails (TRMNL
   markup, crons, the app) until it is replaced. This caused a ~35 minute outage when
   the first rotation was backfilled before the redeploy went live.
3. Re-encrypt every row: from `cmd/next-app`, export `DATABASE_URL`, the same
   `TOKEN_ENCRYPTION_KEYS` (`k3:...,k2:...`) and the existing `TOKEN_FINGERPRINT_KEY`,
   then run `npx tsx scripts/encrypt-tesla-tokens.ts --dry-run` and the real run. It also
   re-encrypts calendar subscription URLs (`SiteCalendarSubscription.encrypted_url`), which use
   the same keys. Re-run until both passes report `scanned=0`. `raced` rows were rewritten by a live refresh and need nothing.
   Dormant and revoked users never refresh, which is why the backfill is required.
   Run `npx tsx scripts/encrypt-trmnl-tokens.ts --dry-run` and then repeat without
   `--dry-run` until both `scanned` and `raced` are zero. Keep the fingerprint key unchanged.
4. Verify (read-only), expecting 0:
   `SELECT count(*) FROM "User" WHERE (NULLIF(access_token,'') IS NOT NULL AND access_token NOT LIKE 'enc:v1:k3:%') OR (NULLIF(refresh_token,'') IS NOT NULL AND refresh_token NOT LIKE 'enc:v1:k3:%');`
   and `SELECT count(*) FROM "SiteCalendarSubscription" WHERE encrypted_url NOT LIKE 'enc:v1:k3:%';`
   Also verify `SELECT count(*) FROM "TrmnlInstallation" WHERE (NULLIF(access_token,'') IS NOT NULL AND (access_token NOT LIKE 'enc:v1:k3:%' OR access_token_fp IS NULL)) OR (NULLIF(refresh_token,'') IS NOT NULL AND refresh_token NOT LIKE 'enc:v1:k3:%');`
5. Retire the old key: set `TOKEN_ENCRYPTION_KEYS` to `k3:<new>` only and deploy, and
   confirm the new deployment is serving as in step 2.
6. Keep `k2` archived in 1Password for as long as the oldest database backup
   (`docs/database-backups.md`): a restored backup still holds `k2` rows.

Failure modes (logs carry the `TokenCryptoError` code, since error messages are not
exported: `KEY_ID_UNKNOWN` = the running deployment lacks a key a row was written with,
usually an un-deployed env change; `DECRYPT_FAILED` = wrong key material for that id or a
copied ciphertext; `KEYS_NOT_CONFIGURED` / `KEY_INVALID` = bad env value):
- Reads throw `No TOKEN_ENCRYPTION_KEYS entry for key id`: a key was removed before the
  backfill finished. Re-add it, deploy, re-run the backfill.
- A key is lost: rows under it are unrecoverable. Rotate to a new key id so those rows are
  identifiable, then null the affected users' `access_token`, `refresh_token` and
  `refresh_token_fp` and set `tesla_refresh_state = 'reconnect_required'`,
  `auth_status = 'revoked'` so they sign in again.

`TOKEN_FINGERPRINT_KEY` cannot be rotated: the backfill does not recompute existing
fingerprints, so changing it makes every refresh compare-and-swap fail. Supporting it
would need a code change (recompute `refresh_token_fp` from the decrypted token).

Tesla token refresh behavior:
- All production refresh callers share the account-level coordinator. Its atomic
  lease claim records `in_flight`, a UUID attempt ID, generation, and start time
  **before** dispatch, and only claims the refresh credential the caller holds:
  a stale caller adopts the stored rotation instead. An expired lease returns to
  `ready` with a two-minute retry floor counted from lease expiry (so a lease
  found long after it died is claimed in the same pass), keeping its attempt ID.
  Verification releases dead leases too. Parallel requests on one client judge a
  401 by the credentials they sent, so only one of them refreshes.
- Rotated credentials, the next generation and the lease release are saved in
  one statement, guarded by the original generation, attempt ID and refresh
  credential fingerprint (not the lease clock), with one retry. Newer OAuth login wins over
  stale completions. Acknowledgement loss cannot authorize another exchange of
  the previous generation.
- `not_dispatched` and `configuration_rejected` return to `ready` with a
  fifteen-minute retry floor; unknown outcomes (429, 5xx, transport, lost body)
  with a two-minute floor, then the same grant is retried. Only definitive
  credential rejection becomes `reconnect_required` with `auth_status=revoked`.
  During a retry floor, Fleet requests fail fast with `TeslaRefreshBackoffError`.
- The dev/beta database copy clears `User` Tesla tokens (and `refresh_token_fp`): a second holder of a
  single-use grant races prod (see `docs/dev-database-copy.md`).
- `is_active` is account eligibility, independent of Tesla health. Refresh and
  verification never deactivate an account. OAuth replaces credentials and
  advances generation while preserving existing eligibility and session version.
  The refresh-outcomes migration reactivates historical inactive accounts (all
  were deactivated by Tesla health) so they can reconnect.
- The detached exchange retains PR #251's independent 18-second deadline,
  request `after()` lifetime, one-second save/cleanup deadlines, and conditional
  cleanup. A caller can stop waiting without canceling a dispatched exchange.
  Process death and response loss still cannot be transparently recovered.
- `TESLA_REFRESH_PAUSED=1` blocks new coordinated refresh exchanges. It does not
  cancel running exchanges or disable login. See the cutover requirements in the
  [operations guide](docs/tesla-auth-remediation-operations.md).
- Every live request rechecks persisted connection state and eligibility. API
  `409` with `code=TESLA_CONNECTION_REQUIRED` means “Reconnect Tesla to update
  your data.” It does not invalidate an otherwise valid app session. Existing
  suspension, session-version revocation, roles, and site ownership checks remain.
- Web/iOS retain authorized stored readings and source timestamps. iOS disables
  unavailable battery commands; widgets preserve cached data on reconnect and
  still discard it on app authorization rejection. TRMNL authenticates its own
  installation token and renders stored data without awaiting Tesla. Its
  background refresh is suppressed for unresolved generations, and stale SoC
  is unknown rather than fresh.
- Structured events correlate `exchangeId`, hashed `accountId` and `generationId`,
  request context, stage, duration, status, and allowlisted error code. Confirmed
  transitions have `persisted=true` and `fromState`/`toState`. Superseded writes
  emit separate events. Credentials, OAuth codes, bodies, and arbitrary error
  messages are never diagnostic fields. Start/outcome/login checkpoints use the
  existing bounded Axiom delivery; runtime logs remain the delivery fallback.

Account verification (`UserRepo.verifyUserStatus`):
- Captures PostgreSQL `xmin` before checking Fleet, then fences health writes
  with that version and current site ownership. Inactive/unresolved accounts
  do not dispatch a probe. A healthy probe cannot clear refresh uncertainty.
- All outcomes preserve eligibility. Fleet access rejection records `error`,
  not refresh-token revocation. Only a typed refresh rejection proves that
  generation unusable; ordinary endpoint 401/403 is insufficient evidence.
- A concurrent login, refresh, suspension, or session-version change supersedes
  the check. It reports retained state and leaves `last_checked_at` unchanged.
  No transaction/row lock spans a Tesla call; membership guards use the final
  statement snapshot. Even a rotation triggered by the probe supersedes it.

### 5. Logout
On the web, **Sign out** ends only this browser session. **Sign out everywhere** ends
sessions in every browser, signs out the iOS app the next time it comes to the foreground,
and disconnects connected apps. Both leave the Tesla connection in place.

Local logout — Route: `POST /logout`
- Signing out takes an intentional POST: the web header's form, or the iOS app's
  URLSession request. A cross-origin POST gets 403 and leaves the cookie alone.
  URLSession may omit `Origin`. For logout only, forms on `no-referrer` pages
  can send `Origin: null` when the browser also sends `Sec-Fetch-Site: same-origin`
  and `Sec-Fetch-Mode: navigate`. All other requests use `isCrossOriginRequest`.
- Records the session identifier as revoked until its 90-day absolute expiry.
  Legacy cookies derive an identifier from the signed token; refresh retains it,
  so a concurrent refresh cannot restore a logged-out session. Copies of legacy
  tokens refreshed before this change have independent identifiers. Database
  errors return 503 and leave the cookie in place for retry.
- Clears `site_auth` (`Max-Age=0`, path `/`) and answers `303` to `/`, so the
  browser follows with `GET /` instead of re-posting to the home page.
- `GET /logout` never signs out (a link, prefetch or image must not end a
  session): it answers `405` with `Allow: POST`.
- Does not bump `session_version`; other devices stay signed in.

Sign out everywhere — Route: `POST /api/auth/sign-out-everywhere`
- Requires an authenticated user (with origin/`sec-fetch-site` checks as
  CSRF defense in depth).
- Increments `User.session_version`, which revokes every outstanding `site_auth`
  JWT on every device: each request blocks on the `sv` mismatch and the proxy
  refuses to renew the cookie. Re-authentication issues a token stamped with the
  new version. The caller's cookie is cleared in the same response.
- In the same statement, revokes every connection: all of the user's
  `OAuthGrant` rows (connected AI apps and integration tokens) and their
  tokens, so MCP calls and integration polls fail at once. Each app must be
  connected again and each script given a new integration token. Pending OAuth authorization codes
  stop redeeming because they are stamped with the old `session_version`.

### Disconnect Tesla

With `ACCOUNTS_SIGN_IN=on`, `/profile` temporarily redirects to `/account`. A session alone
is enough to manage the account, including when it has no homes. With the switch off,
`/profile` retains its existing behaviour and both `/account` and the disconnect endpoint return 404.

**Disconnect Tesla** sends a same-origin, authenticated `POST /api/account/tesla/disconnect`.
The transaction locks the account and its sites before checking Battery Saver. A start in
progress or an active session without another usable restore connection returns 423
(`battery_saver_active`) and leaves credentials intact. Retry once the reserve is restored.
Otherwise one update clears both tokens, the refresh token fingerprint, the refresh lease and attempt ID.
It increments `tesla_credential_generation` so an earlier refresh cannot restore the tokens,
sets `auth_status = 'revoked'` and `tesla_refresh_state = 'reconnect_required'`, and records
`tesla_disconnected_at`. A successful disconnect returns 204. A repeat returns 409 without
changing the timestamp. Either response offers an optional link to revoke consent at Tesla
for the app identified by `connection_client`.

Sessions, account status, homes, memberships, history and settings stay intact. Shared homes
can switch to another member's working connection. The retained `tesla_subject` binds the
account to the same Tesla identity. Once the email check passes, pages requiring Tesla
show `tesla-reconnect` for accounts with a retained subject. Legacy accounts without a
subject see `tesla-connect` instead. A successful reconnect clears `tesla_disconnected_at`.

### 6. Account deletion
Page: `/account-delete` (signed-out visitors go through `/login?callback=/account-delete`;
`/auth/tesla-callback` issues a `site_auth` cookie for that callback even when the
account has 0 Powerwall sites; with `ACCOUNTS_SIGN_IN=on` only for an active account with no confirmed
email: a confirmed or inactive account is sent to `/sign-in?callback=/account-delete` instead, and the callback
passes `createAccount: false`, so a Tesla login with no account creates nothing and lands on
`/account-delete/done?reason=no-account`, which says there is nothing to delete).
Route: `DELETE /api/user`
- Requires an authenticated user and `{ "confirm": "DELETE", "deleteSiteIds": [...] }`
  (`deleteSiteIds` is optional: shared sites to delete for every member instead of just leaving; default is leave), with the same
  origin/`sec-fetch-site` checks as sign-out-everywhere (`isCrossOriginRequest`).
- Restores any active Battery Saver session on sites being deleted (including shared sites
  chosen for deletion) or where no other usable member remains, because deleting the last member removes the record the restore relies
  on. If Tesla needs reconnecting or the restore cannot be confirmed, it returns
  `409`, keeps the account and keeps the session.
- Deletes in one transaction (`AccountDeletionRepo`), locking the `User` and `Site`
  rows in deterministic `ORDER BY id` order so a new Battery Saver session cannot
  slip in. Removes the user's `MobileLoginHandoff`, `TrmnlInstallation`
  (`installed_by_user_id`), and `SiteMember` rows; for sites with no remaining
  members, `EnergyDayArchive` goes first (because `EnergyDaySummary` has `NO ACTION`
  keys to `Tariff` and `TariffSchedule`) followed by `Site`, and finally `User`.
  Surviving shared sites repair their Tesla connection (`SiteRepo.repairConnection`).
- Clears the caller's `site_auth` cookie. Other devices are rejected on their next
  request, because `resolveAuth` no longer finds the user.
- Does not call Tesla to revoke tokens: Tesla documents no revocation endpoint for third
  parties. `/account-delete/done` links to Tesla's consent page
  (`auth.tesla.com/user/revoke/consent`) as an optional step. The form passes the
  deleted account's Tesla app in `?app=`. A missing or unknown app falls back to
  `consentTeslaApp()`. Revoking must follow
  deletion, since pwusage needs the grant to restore the reserve.

### Troubleshooting: "passkey failed" on auth.tesla.com

Tesla supports passkeys as an account sign-in credential. A passkey that a
password manager offers for `auth.tesla.com` will be **rejected by Tesla** if it
was never enrolled through Tesla's own account security page — Tesla holds no
public key to verify it against. The symptom is a "passkey failed" error on
Tesla's page while the password manager insists the passkey is valid.

Resolution: enroll the passkey at
`https://accounts.tesla.com/account-settings/security`, then sign in normally.
Nothing in this app needs to change; the failure happens entirely on Tesla's
origin before our callback runs.

## Emailed sign-in and passkeys

An account can sign in without Tesla: an emailed link or code, then optionally a passkey. Code:
`src/lib/accounts/` (see its [README](cmd/next-app/src/lib/accounts/README.md)), routes under
`/api/auth/email`, `/api/auth/passkey` and `/api/account`.

**Switch.** `ACCOUNTS_SIGN_IN=on` turns the feature on, read on every call. Off, `/sign-in`, `/account` and
every route above answer 404. Production stays off until launch. Tesla sign-in is unaffected either way.
On, the signed-out home page (`/`) and every sign-in-required screen (except Reconnect Tesla) offer
**Sign in with email** next to **Sign in with Tesla**; off, they offer only Tesla. Sign-in-required screens show
**Sign out** only when a stale session cookie exists to clear (expired session, Tesla reconnect), never when signed out.
The site header follows the same rule: it asks `/api/auth/status` once per page load and hides its profile and
sign-out icons only on a definite signed-out answer (`site_auth` is httpOnly, and reading cookies in the root
layout would make cached pages dynamic).

**Challenge.** `POST /api/auth/email/start` emails one link and one six-digit code for the same challenge.
Valid 15 minutes, single use (one conditional `UPDATE`). Both secrets are stored only as HMAC-SHA256
hashes of `email-challenge:<challengeId>:<secret>` keyed with `AUTH_SECRET`. The fifth wrong code immediately returns `too_many_attempts` and ends the challenge.
The database counts guesses under a row lock. The link opens `/sign-in/link`, which waits for a button press before it consumes anything
(why: `DesignDecisions.md` "Accounts: `tesla_email` apart from `User.email`, and sign-in links that need a button"). An `email_change` challenge carries
`&p=change` in its link. Both the update and the status lookup require the original purpose and account.
A mismatch reads as unknown and leaves the challenge and its attempt count untouched.
Deployed email links require a configured HTTPS `NEXT_PUBLIC_APP_URL`. Sign-in and account pages
block framing and omit the referrer on outgoing requests.

**Limits** (fixed one-hour windows, counted per hashed subject in `"AuthRateLimit"`; `src/lib/auth-rate-limit.ts`):
5 sign-in or change emails per address, 20 per IP, 30 code checks per IP, 60 passkey sign-in option
requests per IP and 30 passkey verification requests per IP. Registration options and registration
completion share a budget of 40 requests per account. Over a limit answers 429 with a retry time. A database error fails closed (503); a
missing table (deploy before migration) is allowed. Send results never reveal whether an address can
receive mail: a suppressed or failed send still reports `sent`.

**Account matching** (`accountForConfirmedEmail`). A verified address signs in to, in order: the account whose
`User.email` is that address; the account with no confirmed email whose `tesla_email` equals it (one
guarded `UPDATE`, so it becomes confirmed); otherwise a new empty account. An inactive match blocks both confirmation and sign-in.

**Email columns.** `User.email` holds only a confirmed address (with `email_verified_at`). `User.tesla_email`
is the Tesla profile email, written only by Tesla sign-in; TRMNL no longer fills the account email. Anything
that shows an address uses `COALESCE(email, tesla_email)`. Account verification (`check-users`) skips
accounts that never had Tesla (no token, no subject, no `tesla_email`, no sites). See "Email uniqueness".

**Sessions.** Every web sign-in (Tesla, email, passkey) goes through `issueWebSession` in
`src/lib/web-session.ts`, which sets the `site_auth` cookie and logs `auth.session.issued`. The 90-day
absolute cap and sliding refresh in "Session refresh behavior" apply to all. The Tesla callback signs with
that login's own sites and roles; an account with no sites is valid for email and passkey sign-in. The
post-sign-in `next` path must pass `sameSitePath` (`src/lib/safe-path.ts`).

**Passkeys** (WebAuthn, `@simplewebauthn/server`). User verification is required. Available only when
`ACCOUNTS_SIGN_IN=on`, `WEBAUTHN_RP_ID` is set and the request host equals it. On other hosts the passkey
routes answer 404 and the UI is absent. Credentials are
bound to the RP ID (beta: its own host; production: the launch host). Only an account with a confirmed email
can register one. Each account can store up to 20 passkeys. We store the public key, counter and dates.
Sign-in failures (unknown credential, bad challenge, bad signature, unusable account) look identical to
the client. A credential removed before the last-use update cannot start a session. Passkeys can be
removed on `/account` and email sign-in keeps working. The database requires the counter to advance
unless both values are zero. Registration sends a security notice to the confirmed address.
Signing out everywhere expires pending passkey registrations and email changes in the same statement
that revokes sessions. Existing passkeys stay registered.

**Email change.** Starting a new change expires the same account’s earlier pending changes, including
their links. Sign-in challenges stay valid. The code goes to the new address. Only an active account
can complete a change. A previously confirmed address gets a notice that omits the new address.

Events and monitors: [`docs/operations/observability.md`](docs/operations/observability.md).

### iOS sign-in (accounts on)

The native iOS app signs in with email and passkeys. Two server pieces support it:

- **Apple app-site association.** `GET /.well-known/apple-app-site-association`
  (`cmd/next-app/src/app/.well-known/apple-app-site-association/route.ts`) serves
  `{"webcredentials":{"apps":["6HQGHHRK87.fm.rodeo.pwusage"]}}` as `application/json` with
  `Cache-Control: public, max-age=3600`, on any host. The app id is the Apple team id plus the bundle id
  from `cmd/ios-app/project.yml`; Apple checks it before the app may use passkeys for the site.
- **Passkeys flag and switch header on `/api/auth/status`.** With `ACCOUNTS_SIGN_IN=on`, the 401 bodies
  (`signed-out`, `session-expired`) gain `passkeys: boolean`, which is `passkeysAvailable(request)`: the
  switch on, `WEBAUTHN_RP_ID` set and the request host equal to it. Every status response (204, 401, 409)
  also carries `X-Accounts-Sign-In: on`, so a client can tell a server with the switch on. With the switch
  off, neither the header nor `passkeys` is sent and the bodies are unchanged.

**What the app does with them.** The app sends the same web endpoints the browser uses (`/api/auth/email/verify`,
`/api/auth/passkey/*`, `/api/account/email*` and `/api/account/passkeys/*`) from its own `URLSession`, and gets the same `site_auth` session. It
learns the switch is on from `X-Accounts-Sign-In: on` on any `/api/auth/status` response and maps the status
to a gate (`AuthGate`, `PWUsageCore/Accounts`): `signed-out`/`session-expired` show email sign-in (with a
passkey button when `passkeys` is true), `email-unconfirmed` shows the confirm-email code screen, `tesla-connect`
shows "Connect Tesla", and `tesla-reconnect` shows "Reconnect Tesla". A server without the header keeps today's Tesla
sign-in, unchanged.

**Passkeys on the app.** The app's Associated Domains entitlement is `webcredentials:$(PWUSAGE_PASSKEY_DOMAIN)`, one host per build
configuration (`cmd/ios-app/project.yml`), and Apple fetches that host's
`/.well-known/apple-app-site-association` (above), so the host must pass it through Cloudflare. A passkey made in
the app is the same credential Safari uses on that host, and the reverse. After a code sign-in the app offers a
passkey once, behind Face ID, only when `/api/auth/email/verify` answers `offerPasskey: true` (the same rule as the
web offer: a passkey host and an account with no passkey yet), so an account that already has one is never asked
to make a second. Sheets present over a stable window anchor (`PresentationAnchor`), which keeps the
Tesla sheet over the app's window on a Mac.

**Connecting Tesla.** The signed-in app connects Tesla with the connect ticket flow in "Mobile connect" below
(`POST /api/mobile/connect-ticket`, then `/login?…&connect_ticket=…` in `ASWebAuthenticationSession`: peeked at
`/login`, claimed at `/auth/tesla-callback`). With the switch on the app's UI never offers Tesla as a way to sign in (sign-out and an expired session go to
the account sign-in), and the mobile handoff returns a session for the ticket's account. The server still accepts a
plain mobile Tesla sign-in (no `connect_ticket`) until piece 6 (see `TODO.md`).

**Settings → Account.** With the switch on (and outside the demo), Settings has an "Account" row that opens
`<apiOrigin>/account` in Safari (`AccountSettingsPresentation`). There is no app-to-web session handoff: the
browser signs in on its own, with an email code or a passkey.

## Accounts gate (`ACCOUNTS_SIGN_IN=on`)

With the switch on, a signed-in page needs a confirmed email and a working Tesla connection.
`resolveReauthReason()` (`cmd/next-app/src/lib/reauth.ts`) answers in this order: `signed-out` (no cookie),
`session-expired` (cookie, no user), `email-unconfirmed`, `tesla-connect` (no token and no Tesla subject),
`tesla-reconnect` (token missing or needing re-auth, from the database only, never a live Tesla call).
Pages render `SignInRequired` for the reason. `resolveReauthReason()` itself logs `auth.gate.shown { reason }`
when the switch is on, never for `signed-out`; `/api/auth/status` passes `{ log: false }`, so its probes do not
count. Off, only `tesla-reconnect` (and signed-out/expired) exist.

**Email-first `/login`.** Signed-out web visitors go to `/sign-in`, except mobile handoffs and `/account-delete`.
Tesla is never a way to sign in on the web: `/login` records the signed-in account in the attempt cookie
(`connectUserId`), and `/auth/tesla-callback` connects only if that same account is still signed in (signed out
or swapped mid-flow: back to `/account`, nothing exchanged). An attempt with no bound account (or a legacy
attempt) goes to `/sign-in` before the code is exchanged, unless it is a signed-out `/account-delete` (see
section 6). These rules apply only to a callback that matches its attempt: one with no matching attempt
(expired, lost, forged) or a native `v2.m.` one still ends as `state-mismatch` (401, or the app's callback).
Rejections log `tesla.sign-in.web-rejected { loginId, reason: session_changed | not_a_connect |
confirmed_account | inactive_account | no_account }`.
`/oauth/authorize` shows an email card (`/sign-in?callback=<authorize path>`) when signed out or expired, and
`SignInRequired` for the other reasons; off, it keeps "Continue with Tesla". The emailed link carries no
callback, so both email flows remember it in a 15-minute httpOnly cookie (`email-callback-cookie.ts`):
`email_callback` for sign-in and `email_change_callback` for the email-unconfirmed gate's change, where the
code form's own callback wins. Verify clears the cookie.

**Mobile connect (the signed-in app connects Tesla).** The app's Tesla login runs in `ASWebAuthenticationSession`,
which shares no cookies with the app, so the web's cookie-bound connect cannot see who is signed in. The app asks
`POST /api/mobile/connect-ticket` for a single-use ticket (10 minutes, the Tesla login attempt lifetime; stored hashed) and opens
`/login?mobile_challenge=…&mobile_state=…&connect_ticket=…`. With the switch on and valid mobile parameters,
`/login` only **peeks** the ticket (`peekMobileConnectTicket`, read-only, so reloading the sheet still works) and
requires its account to be active at the ticket's `session_version`; it then stores the raw ticket in the attempt
cookie as `connectTicket`. The cookie is plain JSON and never names an account: `/auth/tesla-callback` **claims** the
ticket (single use) and takes the account and session version from that claim, so a hand-edited cookie cannot bind
another account. A native attempt carrying any connect field the callback cannot honour (an account id without a
ticket, or a ticket after the switch was turned off) ends with `connect_unavailable`, never a plain Tesla sign-in. `/login` applies the same rule to a mobile request that carries
`connect_ticket` at all: with the switch off or an empty value it logs `rejected { reason: 'unknown' }` and ends the sheet with
`connect_unavailable` instead of falling through to a plain sign-in. Minting is limited to 20 tickets an hour per account (429
`retry_later`, 503 if the counter is unavailable), and a new ticket supersedes the account's earlier unconsumed ones.
`accounts.mobile-connect-ticket.rejected { reason }` is logged at `/login` (peek: `unknown`, `used`, `expired`,
`stale_session`) and at the callback (claim failure, a forged or unusable attempt as `unknown`, or `stale_session`);
`…redeemed { account }` means the callback claimed the ticket. A used, expired, unknown or stale ticket at `/login`
ends the sheet with `pwusage://auth/callback?error=connect_unavailable&state=…`, never reaching Tesla. A
`connect_ticket` on a web login is ignored (not peeked). The callback runs
the same decision as the web (same account, fold an empty account into the Tesla one, or refuse) through
`decideConnect`, and re-checks the account's `session_version` before the Tesla exchange and again before the
decision (and before a fold, via `expectedFromSessionVersion`): a sign out everywhere during the Tesla exchange
ends with `connect_unavailable`. A refusal ends with `error=connect_refused&reason=…` (`owned_by_confirmed_account`,
`signed_in_account_not_empty`, `resolved_account_inactive`, `no_energy_products`, `identity_conflict`), never a
masked email.

**Mobile Tesla sign-in (no ticket).** With the switch on, a plain mobile Tesla sign-in (no `connect_ticket`) that
resolves to an account with a confirmed email (passkeys need one, so this covers them) gets no handoff: the callback
logs `tesla.sign-in.mobile-rejected { loginId, reason: confirmed_account }` and ends the sheet with
`error=account_sign_in_required&state=…`. The current app never offers this path with the switch on; the refusal
covers older builds and a build that could not read the switch. An account with no confirmed email still signs in
with Tesla, and the switch off changes nothing. Tesla's code is already exchanged by then, so the account's Tesla
tokens are refreshed (same Tesla login); only the session is withheld.

A same-account reconnect continues the app session. The ticket and handoff carry the verified cookie's
`sid` and `orig_iat` in the database. The server checks local revocation and the 90-day limit at ticket peek,
claim, after the Tesla exchange and at `/api/mobile/session`. The replacement cookie keeps both claims, so even
a logout racing the response revokes it. A ticket missing the session identity is rejected. The handoff insert
also requires an active account at the ticket's `session_version`, so signing out everywhere wins.

A fold rechecks the source session under the account locks and starts a fresh session for the destination
account. The handoff insert checks the destination's `session_version` read under those locks, so a later
sign-out-everywhere cannot be undone. A connect
handoff is flagged `allow_no_sites`, so a zero-site result (for example a fold into a Tesla account that lost its
Powerwall) still opens a session for the resolved account and the app shows its no-sites screen, as on the web; plain
sign-in handoffs keep refusing zero sites.

**Connect, fold, refuse.** A signed-in active web account H that completes the Tesla callback
(`tesla-callback/route.ts`, `provider-connect.ts`, `account-fold.ts`) is "connecting". H is **empty** when it
has no Tesla subject or refresh token, is not an admin, and owns or created no rows in `SiteMember`, `Site.user_id`,
`OAuthGrant` (integration tokens included), `TrmnlInstallation.installed_by_user_id`,
`SiteCalendarSubscription.created_by_user_id` or `BatteryHoldActivity` (`getConnectAccountSummary`).
`handleTeslaCallback` gets `createAccount: H.isEmpty`, then resolves the login to account L:
- L is H: connected (`same`). The session is continued at H's own session version (`issueWebSession`'s
  `continuingSessionVersion`), so a sign out everywhere during the Tesla exchange issues nothing and sends the
  person to `/account`; a revoked session is never upgraded. It also keeps the current cookie's `sid` and original
  sign-in time, so the reconnect does not fork the session: signing out afterwards still revokes a carried-over twin on
  the other host (`DesignDecisions.md`, domain move).
- L is another active account with no confirmed email (unclaimed), and H is empty: **H folds into L**.
  H's email, `email_verified_at`, `webauthn_user_handle` and passkeys move to L, H is deleted, and the session is
  issued for L, so the account id changes. For an unowned login, an empty H makes a new subject-keyed L and folds into it.
- Otherwise refused, and H keeps its session (and its id) on every refusal. An httpOnly notice cookie
  (`connect-notice-cookie.ts`) carries the reason to `/account`, which reads it without clearing it (the cookie is
  unsigned, so a masked address is shown only in `maskEmail`'s shape and only for `owned_by_confirmed_account`); it lasts up to
  120 seconds, or until a later success, a sign-out or a new session clears it: `owned_by_confirmed_account` (L has a confirmed
  email; the notice carries its masked address, or none after a fold race lost to a claim),
  `signed_in_account_not_empty` (H not empty; also a non-empty H gets `createAccount: false`, so an unowned login
  resolves to `no-account`), `resolved_account_inactive`, `identity_conflict`, `no_energy_products`.
  The fold rechecks under row locks: claimed maps to owned, inactive to resolved inactive, not-empty or missing
  to signed-in not empty. It also rechecks H's session version, so a sign out everywhere during the Tesla
  exchange stops it (no notice, back to `/account`). If a fold loses a race after a brand-new Tesla login created its account, that unclaimed
  account stays and a retry folds into it.
Result events: `accounts.provider-connect.result` (fingerprints only).

**Confirmation.** `confirmEmailForAccount` refuses `tesla_email_of_other_account` only when another active account
with no confirmed email has that address as its `tesla_email`. Separately, with the switch on, an empty active
account that holds the address confirmed folds into the signed-in account when that account has no confirmed
email; otherwise a confirmed holder gives `email_in_use`. The fold rechecks, under its row locks, that the
signed-in session is current and that the holder still holds the proved address. Rationale: `DesignDecisions.md` "One account per Tesla
login (temporary)".

## Domain move and carry-over

Grid Squirrel moves from `pwusage.fm.rodeo` to `gridsquirrel.app`. Beta rehearses it first
(`pwusagebeta.fm.rodeo` to `beta.gridsquirrel.app`); production switches at launch. Spec:
`docs/superpowers/specs/2026-12-15-accounts-move-design.md`.

**The switch.** `LEGACY_APP_URL` is the old origin. Unset, invalid (credentials, or http in production) or equal to
`NEXT_PUBLIC_APP_URL` means no move, and every path behaves as before. `NEXT_PUBLIC_APP_URL` stays the main address.
Redirect origins come only from these two settings, never from the request host
(`cmd/next-app/src/lib/domain-move.ts`).

**Old host.** With the move on, `legacyHostDecision` runs first in `src/proxy.ts` for requests to the old host:

| Request | Result |
| --- | --- |
| `/api/*`, `/.well-known/*`, `/auth/tesla-callback`, `/carry-over/issue` | served as today |
| `/login` (web and iOS `mobile_challenge`) | 307 to the same path and query on the new host, before any cookie is set; served on the old host instead while production `TESLA_CONSENT_APP` still points there, so the two redirects cannot loop |
| page navigation with a `site_auth` cookie | carry-over |
| page navigation without one | 307 to the same path and query on the new host (path set on the canonical origin, never resolved as a relative URL, so `//host` cannot leave the site) |
| anything else (POST to a page, prefetch, RSC) | served as today |

**Carry-over** turns a valid old-host session into a session on the new host, on the same account:

1. Old host proxy sends a page navigation to `<new>/carry-over/start?next=<path>`.
2. `/carry-over/start` (new host) sets a `carryover_nonce_<first 8 hex of the nonce hash>` cookie (random value, httpOnly,
   `SameSite=Lax`, `Secure`, `path=/carry-over`, 120 seconds; named per flow so several tabs restored at once do not
   overwrite each other) and redirects to `<old>/carry-over/issue?nonce=<hash>&next=`. A browser that already
   has a session on the new host skips to `next`. With 5 nonce cookies already pending it skips to `next` without adding
   a sixth, leaving the in-flight ones to finish (they expire in 120 seconds), so the header cannot grow.
3. `/carry-over/issue` (old host route handler) checks the session with `getCurrentSession` (active account, current
   `session_version`), stores a `SessionCarryover` row (hashed single-use code, 60 seconds, plus the old session's
   `sid` and original sign-in time) and redirects to
   `<new>/carry-over/finish?code=`. No valid session redirects to `next` on the new host with no code, and clears the
   old host's dead `site_auth` cookie so later old-host visits go straight across.
4. `/carry-over/finish` (new host) claims the row with one conditional `UPDATE`, checks the nonce cookie against the
   row's nonce hash, clears the cookie and calls `issueWebSession(..., 'carry-over', ...)` with the row's
   `session_version` as `continuingSessionVersion`, so a session ended by "Sign out everywhere" issues nothing. It also
   signs the new cookie with the row's `sid` and original sign-in time, so both hosts share one session: signing out on
   either host revokes both cookies, and the absolute session cap does not restart. A legacy token without them gets a
   fresh session instead. `issueWebSession` refuses (`stale_session`) a continued session whose account was deactivated or
   deleted (with or without a `sid`), whose `sid` was signed out, or that passed the 90-day cap during the code's 60 seconds.

Anything but a top-level page load to any of the three routes (`HEAD`, a speculative prefetch, or a non-navigate
`Sec-Fetch-Mode` such as a cross-site `<img>`) redirects without side effects: no cookie, no row, no claim.

Every failure (`no_session`, `unknown`, `used`, `expired`, `nonce_mismatch`, `stale_session`, `error`) leaves the person
signed out on the new host, never on an error page. Where it lands: `/` for a missing code and for an `unknown`, `used`
or `expired` claim or a failed claim (the stored `next` is not known or not trusted yet), and `next` for everything
else (`next` is validated before the claim only on issue and start). A database error (`error`) in any hop does the
same. `next` goes through `safeCallbackPath` at every hop, capped at 3072 characters, fallback `/`. Issue and finish
answer with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, so the code never reaches the app's logs or a
third party through a Referer header. Vercel request logs may record the finish URL; that is acceptable because the code
is single-use, lasts 60 seconds and is bound to the browser's nonce. Logs hold fingerprints only
(`docs/operations/observability.md`). The session method is `'carry-over'`. Why the nonce cookie exists:
`DesignDecisions.md`.
Code: `src/lib/accounts/carry-over.ts`, `session-carryover-repo.ts`, `src/app/carry-over/*`.

**Connected AI apps (MCP).** While the move is on, `/api/mcp` accepts either `mcpServerUrl(NEXT_PUBLIC_APP_URL)` or
`mcpServerUrl(LEGACY_APP_URL)` as the `resource` (`acceptedMcpResources`). The token endpoint and consent decision accept
both, and a refresh keeps working for a grant minted before the switch, with or without a `resource` parameter (the grant
keeps its stored resource). Old-host OAuth discovery keeps answering. Removing the old resource is a launch follow-up
(`TODO.md`).

**Tesla login origin.** In production, `teslaLoginBaseUrl()` and `productionLoginRedirect()` follow `TESLA_CONSENT_APP`
(`tesla:pwusage` is `https://pwusage.fm.rodeo`, `tesla:gridsquirrel` is `https://gridsquirrel.app`), not
`NEXT_PUBLIC_APP_URL`. Outside production they use the main address. The old host forwards `/login` to the new host
(unless production consent still runs on the old host), so the attempt cookie and Tesla's callback land on the same host; `/auth/tesla-callback` stays served on the old host so attempts
in flight at the switch finish.

**TRMNL.** With `ACCOUNTS_SIGN_IN=on`, a device poll of `/api/trmnl/markup` whose installing account has no confirmed email
gets the "Confirm your email" QR screen (target `/continue` then `/account`) instead of the real screen. The in-app
preview is unaffected.

## Workflow 2: Trmnl Install and Configuration

Installation access and refresh tokens use AES-256-GCM with `TOKEN_ENCRYPTION_KEYS`;
new access tokens also have a domain-separated HMAC using `TOKEN_FINGERPRINT_KEY`
for the atomic loose-pending uniqueness check. The encryption AAD binds the table
and column, not the installation row. Reads accept legacy plaintext during rollout.
Apply the fingerprint migration before deploying the new code, then run
`npx tsx scripts/encrypt-trmnl-tokens.ts --dry-run` and without `--dry-run` from
`cmd/next-app` against the intended database. Re-run until `scanned` and `raced`
are zero. To rotate encryption keys, keep old keys configured, put the new key
first, deploy, run the backfill again to completion, then remove the old keys.
The fingerprint key must remain stable; changing it requires a coordinated rebuild
of all fingerprints and would otherwise break pending claims.


### 1. Install page bootstrap
Page: `/trmnl/install`
- Reads Trmnl callback params (`code`, `installation_callback_url`, optional UUID hints).
- Calls `/api/sites` to list authorized sites.
- If unauthorized, redirects to `/login` with callback back to install URL.

### 2. Setup API (link site to Trmnl installation)
Route: `POST /api/trmnl/setup`
- Requires `{ code, site_id }`.
- Verifies user can access `site_id` via `verifySiteAccess`.
- Exchanges Trmnl OAuth code for Trmnl access token.
- Resolves device UUID exclusively from provider credentials via:
  1. OAuth payload fields
  2. JWT payload decode attempt
  3. Trmnl `/api/me`
- Any client-supplied `uuid` is treated as a hint only: mismatches against the
  provider UUID are rejected with `403`, and an unverified client `uuid` is
  never used when provider UUID resolution fails.
- If the resolved device UUID already exists on another site, requires
  ownership of that existing site (or admin role) and enforces the ownership
  condition atomically at the SQL write (`WHERE "TrmnlInstallation".site_id = ANY(...)`).
- Creates/updates `TrmnlInstallation` with `site_id`, `uuid` (if known), plugin setting id, and Trmnl token.

Pending flows:
- If UUID lookup fails, records a pending installation (with or without `plugin_setting_id`) for later claim.

### 3. Webhook finalization
Route: `POST /api/trmnl/webhook`
- Accepts webhook payload with `user.uuid` and `plugin_setting_id`.
- For opaque-token webhooks, verifies the token against stored `access_token`
  values (existing UUID row, pending `plugin_setting_id` row, or recent loose
  pending rows within 15 minutes) and carries that exact authenticated row
  through to the write. Multiple loose rows matching the same token return
  `409` and remain pending.
- For signed JWT webhooks, matches by verified `uuid` or `plugin_setting_id`;
  if neither correlates to an installation, loose pending rows are left
  untouched for authenticated completion.
- Pending claims execute atomically (`WHERE id = $4 AND uuid IS NULL AND (plugin_setting_id IS NULL OR plugin_setting_id = $2)`):
  legitimate retries by the same device are idempotent (`200`), while competing
  claims return `409`.
- Also opportunistically backfills user email when possible.

### 4. Manage page and manage API
Page: `/trmnl/manage?uuid=...&token=...` (provider launch format)
- Immediately strips `token`, `jwt`, and `handoff` from the visible browser URL
  via `history.replaceState` and keeps the credential out of subsequent API URLs
  and login return URLs.
- Fetches current install and sites via `GET /api/trmnl/manage?uuid=...`
  (passing any TRMNL JWT in the `Authorization: Bearer` header) and `GET /api/sites`.
- If unauthorized (`401`) while holding a TRMNL JWT, exchanges it via
  `POST /api/trmnl/manage/handoff` for a short-lived server-side
  `TrmnlManageHandoff` ID bound to an HttpOnly `trmnl_manage_binding` cookie and
  `uuid`, then redirects to `/login?callback=/trmnl/manage?uuid=...&handoff=...`.
  On return, `POST /api/trmnl/manage/handoff/consume` atomically redeems the
  one-time handoff.

Route: `GET /api/trmnl/manage`
- Authorizes with either:
  1. Valid Trmnl JWT (`Authorization: Bearer` / `X-Trmnl-Token` header) for UUID, or
  2. Valid `site_auth` ownership fallback for an existing installation (user must own the currently linked site, unless admin).
- Returns current linked `site_id` and `plugin_setting_id`.

Route: `POST /api/trmnl/manage`
- Requires `{ uuid, site_id }`.
- Primary auth: verify Trmnl JWT (`token`) for UUID.
- Fallback auth: if no valid Trmnl JWT, allow re-auth only for existing installation when `site_auth` user owns currently linked site.
- Always validates access to target `site_id` before relinking.
- Upserts `TrmnlInstallation(uuid, site_id)`.

### 5. Markup rendering and uninstall protection

Route: `GET /api/trmnl/markup`
- UUID mode:
1. Loads installation by UUID.
2. Verifies `Authorization: Bearer <token>` matches stored Trmnl installation token.
3. Renders markup using linked site data.
- Preview mode (`site_id` query):
1. Requires app auth via `verifySiteAccess(site_id)`.
2. Used by internal preview UI.

Route: `POST /api/trmnl/uninstall`
- Requires `user_uuid` in payload.
- Requires bearer token matching stored Trmnl installation token.
- Deletes installation (idempotent success if already missing).

## Workflow 3: Native iOS login handoff

The native iOS client uses the same `site_auth` JWT and the same site authorization
checks as the website. It does not receive Tesla tokens and does not depend on
cookies being shared between `ASWebAuthenticationSession` and the app's
`URLSession`.

1. The app creates a PKCE verifier, its SHA-256 challenge, and a random app state,
   then opens `/login?mobile_challenge=...&mobile_state=...` in
   `ASWebAuthenticationSession`.
2. `/login` validates the challenge/state formats and stores them in the isolated
   attempt cookie with a random handoff attempt UUID. It then uses the existing
   Tesla OAuth state and nonce flow.
3. The normal Tesla callback validates OAuth state and nonce and provisions the
   user/sites as it does for web login. For the mobile path only, it stores a
   five-minute handoff row containing the user/site/role claims, PKCE challenge,
   app state, attempt UUID, expiry, a SHA-256 hash of a random opaque code, and
   the account's `session_version`, read in the same INSERT statement.
   The browser is redirected only to the fixed `pwusage://auth/callback` scheme,
   host, and path. That URL contains the opaque code, attempt UUID, and app state;
   it never contains the site JWT or Tesla tokens. No `site_auth` cookie is issued
   to the browser for this mobile flow.
4. The app POSTs the code, attempt UUID, app state, and PKCE verifier to
   `/api/mobile/session` using its own `URLSession`. One conditional SQL UPDATE
   atomically consumes only a matching, unexpired, unconsumed handoff whose
   `session_version` still equals the account's. The verifier is hashed and
   compared to the stored challenge. Replays, wrong state, wrong attempt, expired
   code, wrong verifier, a handoff revoked by sign-out-everywhere, and a handoff
   row with no `session_version` (written before that column existed) fail closed. The route accepts
   only `application/json`; a supplied `Origin` must match the pwusage origin,
   and `Sec-Fetch-Site: cross-site` is rejected. It does not require `Origin`,
   since URLSession requests may omit it.
5. Before issuing a session, the exchange reloads the user and current site
   assignments. Inactive/missing accounts and sites no longer assigned to the
   account are rejected, and so is a handoff whose version no longer matches the
   reloaded account (a sign-out-everywhere that commits after the consume). The
   token is stamped with the handoff's `session_version`, never a newer value read
   later, so an exchange that overlaps revocation cannot mint a usable cookie on the
   older handoff's authority. A fresh login after revocation creates a handoff
   under the new version and succeeds. The response sets the existing `site_auth`
   cookie with `HttpOnly`, `SameSite=Lax`, path `/`, and `Secure` on HTTPS (always
   in production). The app's exchange request opts out of URLSession cookie
   handling (`httpShouldHandleCookies = false`) and returns the cookie to
   `MobileAuthService`, which stores it only while that sign-in attempt still owns
   the sign-in (see below). Later requests send it to existing APIs such as
   `/api/site/[id]/power`, `/api/site/[id]/bill-summary` and `/api/site/[id]/jobs`; those
   routes continue to call `verifySiteAccess`.

Native sign-in ownership of the cookie (`MobileAuthService`): the ownership check
and the store run together on the main actor with no suspension between them. A
sign-in cancelled after its exchange started, superseded by a newer attempt, or
ended by logout/session expiry drops its credential unstored. So a cancelled
first sign-in leaves no cookie for the next launch to find, a cancelled reconnect
keeps the session the app already had, and a late response cannot replace or erase
a newer sign-in's cookie. Logout and session invalidation clear the local cookie
before the auth service first suspends. The app clears account data before sending
the captured cookie to `POST /logout` with automatic cookie handling disabled.
A delayed response cannot erase a newer session. Offline logout clears the
device but cannot revoke the server session until the server receives a request.

The iOS app and its widget extension share the persistent `site_auth` cookie via
Foundation's App Group cookie store (separate Debug and Release groups). The app
migrates an existing app-private session once and removes the old copy, so logout
cannot restore it. On a fresh install, startup maintenance deletes any `site_auth`
cookie left in the shared jar before the app makes an authenticated request, so a
previous install's session is not adopted. Widget timeline requests use the same
site authorization checks as the app. The extension only requests the app-selected
site, discards in-flight results after that selection is cleared/changed, and hides
data on HTTP 401/403. Credentials remain in the system cookie store, outside the
presentation JSON files.

Handoff rows are used only during login. Creating a handoff deletes at most 100
expired rows, keeping cleanup bounded and preventing indefinite table growth
during normal login activity. Dashboard polls
do not query the handoff table. The migration enables RLS, revokes access from
`PUBLIC`, `anon`, and `authenticated`, and grants access to `service_role`.
`session_version` was added later (`20261118191802`) as a nullable column, so rows
written by the previous deploy remain readable and are simply rejected; they expire
within five minutes. A database-backed test
(`session-revocation-postgres.test.ts`) covers creation, revocation, then exchange;
the race with the consume; a fresh login after revocation; and a pre-column row.

The existing proxy still performs sliding JWT renewal. Renewal reloads active
user status, roles, and site assignments near token expiry. `POST /logout` clears
the same cookie and works from the app's URLSession without an `Origin` header. A connected server test passes
the exchange-issued cookie through `verifySiteAccess`, confirms site isolation,
then exercises proxy renewal after a site assignment changes, revoked-user
denial, and logout clearing. The test uses controlled handoff/repository
fixtures; it does not apply or connect the migration. Cookie persistence across
app launches, renewal, expiry, logout, and the custom URL callback still require
simulator and device verification in the native app implementation.

## Integration tokens

Signed-in home members can create and revoke their own integration tokens in
the web app under **Site Settings → Connections**. The token (`pwu_int_…`) is
shown once.

An integration token is an `OAuthGrant` of kind `token`, so it shares the
store, the bearer check and the revocation path with connected AI apps (see
[DesignDecisions.md](./DesignDecisions.md#integration-tokens-are-oauth-grants)).
The grant belongs to one home and one issuing user, has scope `billing:read`
and the resource `urn:pwusage:integrations:v1`, and never expires on its own.
Its single `OAuthToken` row (kind `integration`) holds the SHA-256 digest.
Every poll goes through `authenticateGrantToken`, which checks the token, the
grant, the active user, the user's `session_version` and live access to the
home. Revoking the token, **Sign out everywhere**, or losing access to the home
invalidates it (`401`). Deleting the home deletes the token outright: a
trigger on `OAuthGrantSite` removes a `token` grant once it has no home left
(app grants, which can cover several homes, are kept). A valid token whose grant lacks `billing:read` receives
`403`. Integration tokens are rejected on `/api/mcp`, and MCP access tokens
are rejected on the integration routes.

**Rate limit.** Once a token is accepted, `checkGrantRateLimit` (`src/lib/grant-rate-limit.ts`)
counts the request against its grant: 60 requests per 60-second window, shared by `/api/mcp`
and `/api/integrations/v1/billing`, stored in `GrantRateLimit` so every instance adds to the
same count. Over the limit returns `429` with `Retry-After`. Invalid tokens are not counted. A
limiter database error fails closed with `503` + `Retry-After: 5` (auth just succeeded on the
same database, so an error means it is struggling and more queries would make it worse); the one
exception is a missing `GrantRateLimit` table (`42P01`, deploy ahead of its migration), which lets
the request through. Both are logged as `grant_rate_limit.error`.

`POST /api/oauth/grants` (`{ siteId, name }`, body capped at 16 KB) creates a token;
`GET /api/oauth/grants?siteId=` lists the home's connections, and
`DELETE /api/oauth/grants/[id]` revokes one. The web Connections page and the iOS app's
**Settings → Connections** screen share these routes with the `site_auth` cookie. The two writes use
the same origin check as sign-out-everywhere (`isCrossOriginRequest`): a supplied `Origin` must match
and `Sec-Fetch-Site: cross-site` is rejected, but a missing `Origin` (the app's URLSession) is allowed.
Creation:

- Requires membership of the home. Admin access to the home isn't enough,
  because the token would never authenticate.
- Is bound to the `session_version` the caller's session was validated at, so
  a concurrent **Sign out everywhere** wins (`401`).
- Is refused with `409` once the user has 5 active tokens for the home.

A token that resolves to anything other than exactly one home is rejected
(`401`). The bearer check also requires the grant kind to match the token kind
(`integration` ↔ `token`, `access` ↔ `app`). `POST /api/oauth/revoke`
intentionally ignores `pwu_int_` tokens: it serves OAuth clients revoking
their own access and refresh tokens, and integration tokens are revoked under
**Site Settings → Connections**.

Send `Authorization: Bearer <token>` to `GET /api/integrations/v1/billing`.
The token selects its home. The response includes the same
`currentBill.periods`, `loadTiming` period balances and rates, and
`sources.energyDataThrough` as the app summary. Positive
`loadTiming.periods[].cycleNetExportKwh` means banked exports. Negative
values mean an import gap. The expanded forward schedule used by Smart Shift
is available through the app's bill summary.

Copy the response's `ETag` into `If-None-Match` on the next request. A `304`
has an empty body and tells the client to reuse its previous response. PWUsage
checks the latest stored sample before revalidating the ETag. If the sample is
missing or more than an hour old, it tries the existing throttled Tesla history
refresh during the request. If no newer sample arrives, the previous timestamp
still describes data freshness.

## Remote MCP Server & OAuth 2.1

AI assistants (Claude, ChatGPT, Cursor, VS Code, Antigravity) connect to the stateless Streamable HTTP MCP endpoint at `POST /api/mcp` using **OAuth 2.1 + PKCE (`S256`)** access tokens (`pwu_oat_...`). Personal `pwu_int_` integration tokens are rejected on `/api/mcp`.

- **Discovery:**
  - `GET /.well-known/oauth-protected-resource` (RFC 9728) advertises `resource` (`<origin>/api/mcp`), `authorization_servers`, and `scopes_supported` (`billing:read`, `usage:read`).
  - `GET /.well-known/oauth-authorization-server` (RFC 8414) advertises `authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `revocation_endpoint`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, and `client_id_metadata_document_supported: true`.
- **Client resolution:**
  - **DCR (RFC 7591):** `POST /api/oauth/register` registers public PKCE clients (`pwu_client_...`) with strict `redirect_uris` validation, a 16 KB body cap, IP rate limiting (IPv6 keyed by /64) and a cap of 500 never-used registrations per day.
  - **Redirect URIs** are compared as exact strings (validated, never rewritten), except that a loopback `http:` URI may use any port (RFC 8252 §7.3): desktop apps such as ChatGPT and Codex register none and listen on a random one. The token exchange still requires the exact URI used to authorize. Allowed: `https:` (not PWUsage's own origin), loopback `http:`, and hierarchical custom schemes (`cursor://…`, `com.example.app:/…`). Refused: `pwusage:` (the iOS app's own callback), network schemes (`ws:`, `ftp:`…), opaque handlers (`mailto:`, `tel:`, `sms:`) and browser/OS schemes.
  - **CIMD:** HTTPS URLs on the default port with a non-empty path (never PWUsage itself or an IP literal) are fetched on demand with SSRF guards: the host's addresses are checked against private/reserved IPv4 and IPv6 ranges and the connection is pinned to those checked addresses (no DNS rebinding), no redirects, 16 KB body cap, 3s timeout, strict `client_id` matching.
- **Consent & Tesla onboarding:**
  - `GET /oauth/authorize` validates all OAuth parameters first, prompts unauthenticated users to **Continue with Tesla** (`/login?callback=...`), and lets authenticated users choose which home(s) to share.
  - If a Tesla account has no Powerwall, `/no-sites` offers **Try a different Tesla account** (`/login?switch_account=1`, which sends `prompt=login`) and **Cancel and return to app** (`error=access_denied`).
  - The consent screen shows only what PWUsage can verify: the host publishing a CIMD app (only when the app also returns to that host), otherwise **Unverified app**, and always where the browser returns after Allow. A `client_uri` is shown only when it is exactly the publisher or redirect host. `/oauth/*` sends `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
  - `POST /oauth/authorize/decision` enforces same-origin and a CSRF token bound to the exact request shown (client, redirect URI, PKCE challenge, resource, scope) before issuing a 5-minute single-use authorization code (`OAuthAuthCode`). The code records the user's `session_version` and redeems only while the user is active and that version is unchanged, so **Sign out everywhere** voids codes in flight. Sign out everywhere also disconnects every connected AI app and integration token (below).
- **Tokens, rotation & revocation:**
  - `POST /api/oauth/token` exchanges auth codes (verifying PKCE `S256`, `client_id`, `redirect_uri`, and `resource`) for a 1-hour `pwu_oat_` access token and a 30-day sliding / 90-day max `pwu_ort_` refresh token (SHA-256 hashed at rest).
  - Refresh tokens rotate on every use; presenting an already-used refresh token or replaying a consumed auth code revokes the entire `OAuthGrant` and all its tokens.
  - `POST /api/oauth/revoke` (RFC 7009) revokes the token's grant. Users can also disconnect apps under **Site Settings → Connections** (`GET /api/oauth/grants`, `DELETE /api/oauth/grants/[id]`).
- **User-facing setup:** the public `/mcp` page (footer link, sitemap) and the Connections card show the absolute server address from `mcpServerUrl()` (`src/lib/mcp/server-url.ts`), the same helper `expectedMcpResource` uses, so the address users paste is the canonical `resource`.
- **Per-request authorization:** `POST /api/mcp` validates the `pwu_oat_` token, parent `OAuthGrant`, `resource`, active `User`, and live `SiteMember` intersection on every request. It sends CORS headers (`Access-Control-Allow-Origin: *`, no credentials: access is a bearer token) so browser MCP clients can call it and read the `WWW-Authenticate` challenge. Requests are capped per grant (see **Rate limit** under Integration tokens).

## Authorization Decision Summary

- Human user auth: `site_auth` JWT in cookie, verified per request against DB state (active status, `session_version`, roles, site memberships). Revocation via `POST /api/auth/sign-out-everywhere` bumps `session_version` and invalidates all outstanding JWTs.
- Human user site-level authorization: DB site memberships and roles (or `SiteService` Tesla API fallback on specific server paths that instantiate a Tesla client).
- Device/plugin auth: Trmnl JWT validation (`/api/trmnl/manage`) or installation bearer token (`/api/trmnl/markup`, `/api/trmnl/uninstall`).
- Integration auth: `pwu_int_` integration tokens, stored as `OAuthGrant` kind `token` for one home with resource `urn:pwusage:integrations:v1`. `/api/integrations/v1/billing` requires `billing:read`.
- MCP OAuth 2.1 auth: opaque `pwu_oat_` access tokens bound to `OAuthGrant` + `OAuthGrantSite` and intersected with live `SiteMember` on `POST /api/mcp` (`billing:read`, `usage:read`).
- Tesla backend API auth: tokens from `User` table, auto-refreshed server-side.

## Current Open Gaps

Proxy JWT-renewal diagnostics and Axiom delivery failures remain runtime-only.
Page/request session-rejection and Tesla refresh/verification events reach Axiom.
