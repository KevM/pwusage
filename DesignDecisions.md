# Design Decisions — Why Things Are The Way They Are

Read this before "simplifying" anything it describes. Each item below looks like
it could be shortened, generalized, or deleted — and each one is load-bearing.
`AGENTS.md` and the two per-app guides tell you *how* to work in this repo; this doc records
*why* a handful of non-obvious decisions were made, so a well-meaning refactor
doesn't quietly reintroduce a bug that was already paid for.

The rationale here originally lived only in plan docs (`docs/superpowers/plans/`,
`cmd/next-app/docs/plans/`) and merged PR descriptions. When you change one of
these areas, update the matching section here too.

---

## 1. Cross-instance claim pattern (billable Tesla calls)

**Decision:** Before making a billable Tesla Fleet API call from a path that can
run concurrently, "claim" the work with an atomic conditional `UPDATE` on a
`Site` column and treat `rowCount` as the verdict. Two live examples:
`acquireImportLock` (used by `refreshTodayData`) and `claimLiveRefresh` /
`releaseLiveRefreshClaim` (used by `refreshLiveStatus`), all in
`src/lib/site-repo.ts` + `src/lib/today-refresh.ts`.

**Why it exists:** The app runs on Vercel serverless. In-process throttles
(`globalThis.__todayRefreshState`, in-memory maps) do **not** span instances, so
two concurrent requests — e.g. a TRMNL markup poll and a web live-page load — hit
a cold/expired cache and each make the same billable Tesla call. The atomic
conditional `UPDATE ... WHERE last_live_refresh_at IS NULL OR <= now - interval`
lets exactly one instance win; losers return `cached`/`throttled`, which is what
they wanted anyway.

**Guardrails — do not "simplify" by:**
- Removing the DB claim and trusting the in-process throttle. That is the exact
  bug this replaced; in-process state is per-instance.
- Reusing the import lock for live-status refreshes. They are deliberately
  separate columns/claims — sharing one would make a live-status refresh block a
  data import (and vice versa).
- Dropping the failure-path release (`releaseLiveRefreshClaim`). It restores the
  pre-claim value via compare-and-set so a failed fetch doesn't lock out retries
  for a full interval, *and* doesn't clobber a fresher write from a `force`
  caller. Tests pin this ("does not report in-flight or lock out cold cache
  retries after a failed fetch").
- Making `force` go through the claim. `force: true` intentionally bypasses it —
  the caller explicitly wants a fresh fetch. This is about the live-status claim:
  a manual `refreshTodayData` still takes the import lock normally to serialize
  day-record writes. Passing `force` to `acquireImportLock` would take over an
  active import's lock. The manual mobile cooldown defaults to 15 seconds.
  `MOBILE_MANUAL_IMPORT_NO_COOLDOWN=true` removes that interval on the mobile
  gesture path while retaining the lease and deadline. Leave it unset in
  production until hosted database egress has been measured.
- Dropping `restoreLastImportOn` from `refreshTodayData`. `acquireImportLock` stamps
  `last_import_at` before the fetch, so without the restore one failed attempt
  throttles every caller for its own interval (14 minutes for TRMNL).

Mobile refresh policy prioritizes database egress. The energy summary and
bill routes can validate a saved revision with scalar reads before loading
archive detail. The import lease protects stored history and remains necessary
when extra Tesla requests are acceptable. See the
[refresh plan](docs/plans/2026-11-05-ios-refresh-and-database-egress.md) for
measurement and rollout criteria.

**Known, accepted edge:** the claim advances `last_live_refresh_at` a few seconds
before the fetch completes, so the SoC-age/staleness display can look slightly
fresher than reality for a moment. Judged acceptable versus duplicate billable
calls. (See `docs/superpowers/plans/2026-07-03-live-status-claim-and-token-guard.md`.)

### Refresh-token fingerprint (`User.refresh_token_fp`)

Tesla access and refresh tokens are AES-256-GCM encrypted at rest
(`cmd/next-app/src/lib/token-crypto.ts`, key in `TOKEN_ENCRYPTION_KEYS`). Encryption
uses a random IV, so the same token encrypts to a different string every time and
the claim and save statements can no longer say `WHERE refresh_token = $x`. That
equality **is** the single-use-grant compare-and-swap, so it cannot be dropped.
`refresh_token_fp` stores an HMAC-SHA256 of the refresh token (own key,
`TOKEN_FINGERPRINT_KEY`, deliberately not the encryption key) and both statements
compare it instead: `refresh_token_fp = $fp OR (refresh_token_fp IS NULL AND
refresh_token = $plaintext)`. The second arm only serves rows not yet backfilled.

Do not "simplify" by decrypting in SQL, comparing ciphertext, or comparing in
application code after a read: that reopens the window in which two workers both
believe they hold the grant. Every writer of `refresh_token` must write the
fingerprint in the same statement. Rotating `TOKEN_FINGERPRINT_KEY` invalidates
every stored fingerprint, so it needs a backfill, unlike encryption keys, which
rotate by prepending a new key.

---

## 2. Append-only tariff versioning

**Decision:** `Tariff` rows are append-only. Each save inserts a new version
(`version` + `is_current` on the `Tariff` root, deduped by `content_hash`) and
flips the previous current row to `is_current = false`. There is no
delete-and-reinsert. `EnergyData`'s UNIQUE key is `(timestamp, site_id)` —
**not** `(timestamp, site_id, tariff_id)`. (PR #63; `src/lib/tariff-repo.ts`,
`src/lib/energy-repo.ts`.)

> The authoritative uniqueness key is `(timestamp, site_id)` — see
> `ON CONFLICT(timestamp, site_id)` in `energy-repo.ts`. The `tariff_id`
> *column* is retained for billing aggregation but is not part of the key.

**Why it exists:** The old replace-tariffs-for-site path deleted and reinserted
`Tariff` rows, which caused two real problems:
1. An importer FK race on the changing tariff IDs (which is why the now-deleted
   `remapTariffIds` existed).
2. A latent `ON DELETE CASCADE` that would wipe historical `EnergyData` when a
   tariff row was deleted.
Append-only makes tariff IDs stable forever, so history never dangles. Validated
against the production corpus (PG 17.6): 0 constraint conflicts.

**Guardrails — do not "simplify" by:**
- Reintroducing delete/replace of `Tariff` rows, or adding `ON DELETE CASCADE`
  from `EnergyData` → `Tariff`. History must survive tariff edits.
- Adding an `is_current` filter to the billing name/rate resolution. Historical
  `EnergyData` rows point at *old* tariff versions; billing must resolve names
  and TOU rates across **all** versions or old rows render as "Unknown". This is
  deliberate and commented in `tariff-repo.ts` ("No is_current filter on
  purpose") and `tou-aggregation.ts`. Only the live `Schedule` / `site.tariffs`
  load is current-only.
- Removing `content_hash`. It's the idempotency key — re-saving identical tariff
  content is a no-op instead of a spurious new version. The insert is serialized
  by locking the parent `Site` row to keep the check race-free.

**Selections sit on top of versions (2026-11-17).** Which version applies on
which dates is a separate, protected *selection* with its own chooser, saved
Tesla originals and range-bound verification; source (`tesla`, `manual`,
`estimated`) never changes to mark a choice. Do not use `source = manual` to
protect a public plan, or treat `estimated` as disposable when an owner chose
it. Every change goes through a server review whose hash the commit must
match. Rationale: [rate plan selection design](docs/plans/2026-11-17-rate-plan-selection-design.md).

---

## 3. Loose-pending TRMNL installation flow

**Decision:** `POST /api/trmnl/setup` may create a "loose pending"
`TrmnlInstallation` row with **NULL `uuid` and NULL `plugin_setting_id`** — just
`site_id` + the Trmnl access token. See `src/app/api/trmnl/setup/route.ts` and
`src/app/api/trmnl/webhook/route.ts`.

**How claiming is bound:**
- **Opaque-token webhooks** (`findRecentLoosePending` within the 15-minute window)
  require exactly one loose row to match the `Bearer` token against the stored
  `access_token` (timing-safe). Multiple matches return `409`. The webhook
  carries the authenticated row through to an atomic `claimPendingById`, which
  checks the token, age, and uniqueness again before changing a loose row.
  Every pending claim requires the row's UUID to still be null.
- **Signed JWT webhooks** only claim by verified `uuid` or `plugin_setting_id`.
  When neither correlates to a pending row, loose pending rows are left
  untouched for authenticated completion rather than guessing by recency.
- **Competing claims & retries:** `claimPendingById` is atomic (`AND uuid IS NULL`);
  a legitimate retry by the same device succeeds idempotently, while a competing
  device receives `409 Conflict`.

**Why it exists:** At setup time we try three ways to learn the device UUID (OAuth
response fields → JWT decode → Trmnl `/api/me`). All three can fail. When they
do, we still want the install to succeed, so we persist what we have rather than
discarding the setup.

**Guardrails — do not "simplify" by:**
- Deleting the loose-pending fallback because the UUID "should always be
  available." It isn't always; removing it makes installs silently fail when
  UUID resolution fails.
- Allowing signed JWT webhooks to claim an uncorrelated loose pending row by
  recency — that lets an unrelated installation hijack another user's pending setup.
- Removing `AND uuid IS NULL` from `claimPendingById` — that reopens the race
  where a competing webhook overwrites a completed claim.

---

## 4. Battery provenance = relative flow accounting (no SOC, no genesis seed)

**Decision:** The battery cost-basis "tank" is **relative flow accounting**, not
an absolute state-of-charge gauge. It adds observed charge (valued at the hour's
metered rate), removes observed discharge proportionally, tracks the solar/grid
cost blend, and clamps to non-negative. It never reads absolute battery fullness
(`battery_soc`). One-time genesis seeding (`computeGenesisSeed`) was **removed**
in Phase C2; on-read arbitrage starts from an empty tank.

**Why it exists / why genesis was dropped:** Absolute `battery_soc` fed *only*
the genesis anchor (cost basis for energy already in the battery before the data
window). But `battery_soc` is populated only from Tesla SOE history, and the
`index-history` backfill runs `new Importer(client, { fetchSoe: false })` to
halve Tesla calls and avoid 429s — so every backfilled row has
`battery_soc = null`. Genesis therefore never anchored for the bulk of history;
it was already a no-op. Dropping it removed dead complexity, not real behavior.

**Cost of dropping it:** the only loss is un-attributable early discharges — at
most ≈1 battery-capacity of discharge at the very start of history. It's bounded
and non-accumulating (self-corrects after one charge/discharge cycle).

**Guardrails — do not "simplify" or "improve" by:**
- Re-adding SOC-based cost basis / genesis seeding to "make provenance more
  accurate." It looks like a gap; it's a deliberate no-op removal. If true
  startup attribution is ever genuinely wanted, raw 5-minute `EnergyData` is kept
  forever, so SOE for just the genesis window can be re-fetched — do that, don't
  resurrect the old anchor.
- Feeding `battery_soc` into the tank as if it were reliable. It's frequently
  NULL on backfilled rows.

(See the Phase C2 plan's "Decision: no genesis seeding" section.)

---

## 5. JWKS stale-key serving: a bounded availability trade

**Decision:** The jwks-rsa client is configured with `cacheMaxAge: 10 min` and
`cacheMaxAgeFallback: 60 min`, plus an `onStaleCacheFallback` logger. OIDC
discovery is cached per issuer for 1 hour (`getTeslaJwksUri`), and a failed
discovery **reuses the previously discovered URI** rather than falling back to a
hardcoded one. See `cmd/next-app/src/lib/tesla-auth-service.ts`.

**What it actually costs:** jwks-rsa measures the stale window as
`Date.now() - fetchedAt < cacheMaxAge + cacheMaxAgeFallback`
(`node_modules/jwks-rsa/src/wrappers/cache.js:32`). So the exposure is the
**sum, not the fallback alone: 70 minutes** from the last *successful* fetch, not
60. If Tesla rotates a key and the old one is compromised, that old key stays
trusted for up to 70 minutes. `cacheMaxAge` is therefore not merely a freshness
target — it adds to the window. Do not "tune" `cacheMaxAge` without re-reading
this paragraph.

**Why it exists:** when Tesla's JWKS endpoint is unreachable *and* the normal
cache window has expired, the default behavior is to fail. That means a single
Tesla-side JWKS outage fails **every login** for up to the next successful
fetch. This trades a bounded, observable security exposure for login
availability. The window is sized to *our tolerance for stale keys* — it does not
grow if Tesla's JWKS is down longer, it simply stops helping.

**Observability:** `onStaleCacheFallback` logs on every single degraded serve, so
a prolonged outage cannot pass silently. It does **not** fire on a kid miss, and it
does not fire on jwks-rsa's own internal rate limiter rejecting the request
(`wrappers/rateLimit.js`) — that path never reaches the cache at all. What it does
*not* distinguish is "unreachable" from "reachable but unhappy": the library sets
`isEndpointUnavailable = true` on **every** `getKeys()` failure (`JwksClient.js:49`)
and rejects any non-2xx (`wrappers/request.js:36-38`), so an upstream **429**, a
WAF **403** or an HTML error page all log as "endpoint is unavailable" and each
serves a stale key for up to the full 70 minutes. No security consequence — a stale
key is still a real, verified key, and the window is unchanged — but the
diagnostic is misleading: an operator debugging a 429 reads "unavailable" and goes
looking for a network problem that is not there. Read the `endpointError` field
in the log before concluding the endpoint is down.

**Guardrails — do not "simplify" by:**
- Deleting `cacheMaxAgeFallback` because "the cache already covers it." Without
  it, jwks-rsa skips building the stale-key store entirely
  (`wrappers/cache.js:20`), so the availability guarantee silently evaporates
  while the code still looks configured.
- Widening either window without treating it as a security decision. The sum is
  the exposure; see above.
- Dropping the `if (cached)` reuse branch in `getTeslaJwksUri` in favor of
  falling straight through to `getFallbackJwksUri`. For the `/nts` issuer the
  fallback URI is the wrong key set, so a transient discovery failure would
  downgrade an `/nts` token to the base `/v3` key set and manufacture a
  spurious kid miss. This is the exact bug fixed in Task 2.
- Adding manual validation of Tesla's well-known keys or an eager key-set check.
  This has been attempted a few times, and each attempt hit Tesla-published keys
  and issued-token `kid`s being out of sync. The current refetch-on-miss plus
  bounded stale-cache behavior is the stable path; revisit only with a reproduced
  live mismatch (see `TODO.md`).
- Downgrading `onStaleCacheFallback` to `debug`. It is the only signal that the
  availability trade is actively being paid.

### jwks-rsa internals we depend on (jwks-rsa 4.1.0)

Every item below was verified against `node_modules/jwks-rsa/src/`. Each has
already cost a review cycle; a silent change to any of them is a security
regression, not a refactor.

| Behavior we rely on | Location | What breaks if it changes |
| --- | --- | --- |
| Options named `cacheMaxAgeFallback` / `onStaleCacheFallback` | `wrappers/cache.js:6` | **Silent.** The stale store is only built when `cacheMaxAgeFallback` is truthy, so a rename disables the guarantee with no error. |
| Stale window is `cacheMaxAge + cacheMaxAgeFallback`, not the fallback alone | `wrappers/cache.js:32` | Undocumented 70-minute exposure becomes something else. |
| `onStaleCacheFallback` is called as `(err, kid, staleKey)` | `wrappers/cache.js:35` | Our logger reads `err.message` and `kid`. |
| The fallback triggers **only** when `err.isEndpointUnavailable` | `wrappers/cache.js:30`, set at `JwksClient.js:49` | A kid miss or rate limit could start serving stale keys, and the log would no longer mean "endpoint outage." |
| `SigningKeyNotFoundError` is the only "kid absent" error; transport failures never masquerade as it | `JwksClient.js` | **Security-critical.** See below. |
| `jwksRequestsPerMinute` defaults to 10 | `wrappers/rateLimit.js:6` | We pin 10 explicitly, so behavior is stable. |
| `timeout` defaults to 30000ms | `JwksClient.js:12` | We pin 5000ms. |

**Cooperation with the Task 3 invariant:** `handleTeslaCallback` treats
`KidNotFoundError` as "signature unverifiable" and takes a degraded path that
**bypasses signature verification**. Only a *confirmed* missing key maps to it;
every other error propagates unchanged. Serving a stale key is what keeps a
jwks-rsa outage from manufacturing a spurious `KidNotFoundError` and quietly
opening that bypass — so the availability trade also happens to be a safety
trade. It is not a substitute for the invariant: if jwks-rsa ever started
reporting an unreachable endpoint as `SigningKeyNotFoundError`, this section's
reasoning inverts and the bypass would open.

**If jwks-rsa is upgraded:** re-verify the table above before trusting it. In
particular, a rename of the two cache options fails *silently* — the code
continues to pass tests that only assert the options were passed.

### Verification timeout ownership

**Decision:** no timeout wraps ID token verification as a whole. Each network leg
owns its own bound — `DISCOVERY_TIMEOUT_MS` (5s) on the discovery fetch,
`JWKS_REQUEST_TIMEOUT_MS` (5s) on the jwks client. `handleTeslaCallback` awaits
`verifyTeslaIdToken` directly.

**Why it exists:** 2ca62ef raised the callback route's `maxDuration` to 60s and
raced `verifyTeslaIdToken` against a 3s timer, which had two defects:

- **It mislabeled slow as invalid.** On expiry the race rejected with a plain
  `Error('Verification timeout')`, which is not a `KidNotFoundError`, so
  `handleTeslaCallback` failed closed with `invalid-id-token`. A slow network was
  indistinguishable from a bad token.
- **It leaked.** The `finally` cleared the timer but nothing cancelled the
  in-flight JWKS fetch, so the rejected race left a request running that later
  installed the module-level jwks client.

**Do not reintroduce an outer race by:**

- Asserting that "cached" means non-blocking. A warm *discovery* cache skips only
  the discovery fetch; a cold JWKS fetch can still take the full
  `JWKS_REQUEST_TIMEOUT_MS`. A claim that a warm cache "cannot hang" is true only
  of `getTeslaJwksUri` in isolation, not of the whole verification.
- Expecting the per-request timeouts to improve the login outcome on their own.
  A slow **JWKS** fetch still fails the login with `invalid-id-token`; only the
  cause recorded in the logs changed. The **discovery** path is what started
  succeeding, because a slow or failed discovery falls back to the cached or
  hardcoded issuer URI and the login proceeds (see the fallback note in
  `getTeslaJwksUri`).
- Writing a regression test that injects a `verifyIdToken` dep and expects it to
  be slow. An injected dep takes a separate, untimed branch in
  `handleTeslaCallback`, so such a test passes with or without the race. It must
  drive the real verifier and inject the delay at the fetch boundary.

### Refresh outcome, credential usability, and account eligibility (2026-10-29)

**Decision:** replace the former message-substring classification and Tesla-driven
account deactivation. Only Tesla rejecting the grant (`invalid_grant` /
`login_required`) requires a reconnect. The durable states are `ready`,
`in_flight` and `reconnect_required` (`uncertain` remains only for legacy rows).
An unresolved exchange (429, 5xx, transport loss, lost response, expired lease)
returns to `ready` with a two-minute retry floor and retries the **same** grant.

Typed outcomes distinguish confirmed non-dispatch, parsed credentials, confirmed
credential rejection, client configuration rejection, and unknown remote outcome.
Refresh host fallback is disabled after dispatch, including transport failures and
5xx. Authorization-code fallback remains separate. HTTP status plus allowlisted
OAuth error codes establish rejection; arbitrary messages and a bare 401 do not.

**Why retrying is safe:** the lease serializes exchanges, so if Tesla consumed
the grant and the response was lost, the replacement exists nowhere: refusing to
retry cannot save it and guarantees a reconnect. Retrying succeeds whenever the
grant was not consumed (every 429/5xx/connect failure, and Tesla's reuse grace
window), and otherwise ends in a definitive `invalid_grant`. The first version of
this decision made every unknown outcome a permanent reconnect, which turned
each upstream blip into a manual re-login.

**The one precondition:** no other system may hold the same grant. A second
holder (the beta/dev copy of prod `User` rows did, until 2026-10-29) races prod
for single-use rotations, and a retry there can trip Tesla's reuse detection
against the grant prod is using. `scripts/sanitize-dev-copy.sql` clears copied
Tesla tokens; never reintroduce a second holder.

PR #251's detached exchange lifetime, bounded persistence/cleanup, and guarded
save remain. Generation and attempt ID fence each write against newer login; the
save is deliberately **not** fenced by the lease clock, because once Tesla
rotated, losing the new grant is the one unrecoverable failure. An expired lease
keeps its attempt ID through the backoff so a slow worker can still save. The
claim matches the caller's refresh credential, so a stale caller adopts the
stored rotation and never marks the account in flight. Before each Fleet request
clients adopt newer stored credentials; an in-flight refresh elsewhere is not an
error, and a request during the retry floor fails fast instead of sending a
rejected access token.

`is_active` represents account eligibility. Tesla health changes never suspend
an account or revoke a valid app session. The migration reactivates historical
inactive accounts: every past writer of `is_active = false` was Tesla-health
driven, and OAuth login no longer resets it, so they could never reconnect. Fleet verification records health only, preserves eligibility, and
uses the existing row-version/membership fence. Commands and background callers
recheck persisted connection state before dispatch. App suspension, ownership,
roles, and session-version revocation continue to deny access.

TRMNL markup reads stored data and schedules lifecycle-retained work after the
response. Reconnect preserves installation linking, renders the reconnect message,
and suppresses background Tesla work. Web/native clients preserve stored data
and timestamps on connection-required responses; invalid app access still fails.

**Observability:** only confirmed database transitions claim `persisted=true`.
Attempt/account/generation correlation distinguishes a lost response from an
actual rejection, configuration outage, superseded save, and OAuth restoration.
See [operational verification and safe cutover](docs/tesla-auth-remediation-operations.md).

**Pinned by:** fetch-boundary tests for lost/truncated responses and login fallback,
real PostgreSQL crash/concurrency/persistence tests, API session/ownership tests,
TRMNL DB-only rendering tests, and native reconnect/cache tests.

---


`cmd/next-app/docs/plans/2026-05-21-architectural-review.md` is partly generic
boilerplate and contains claims that don't match the codebase. It carries a
supersession banner. **Verify any claim there against current code before acting
on it.**

## Login callback: persist credentials before product import

**Decision:** `TeslaAuthService.handleTeslaCallback` writes the rotated access and
refresh tokens *before* calling `getProducts()`. Product, site-import, and region
failures are returned as explicit `fleet-api-failed` results, never as `success`
with an empty site list.

**Why it matters:** the callback exchange can rotate the refresh token. Fetching
products first meant a transient Fleet failure could discard the new refresh
token, while the old success-shaped result set no web cookie and left the user
looking silently signed out. Admins are the deliberate exception: a product
failure does not block admin access, because recovering partner registration or
a region problem requires an admin session.

**Exception: new accounts with no energy products.** A brand-new account whose
product list *loads* but has no energy product is not stored at all (no `User`
row, no tokens, no session), because a product-less sign-in is likely a Powerwall
changing owners. This is the one case where products are fetched first. Existing
users, admins and failed lookups still persist first, for the reasons above.

**421 has two meanings — do not collapse them.** Tesla also answers 421 with
`Account … must be registered in the current region <host>`, meaning the partner
app is not registered in that region. The named host is usually the current host,
so following it is a no-op. `parseTesla421` classifies the body; only
`out-of-region` answers switch hosts, and `TeslaRegionError` surfaces every other
421 without interpolating the raw body (which `isTeslaAuthError` substring
matching could otherwise misread as a terminal auth failure). The partner case
must be fixed by registering the app for that region, not by retrying the request.
A learned host is persisted for the token owner (or the site's user), so later
clients start from the correct region instead of rediscovering it with a 421.

The authorization-code exchange sends `audience` set to the documented Fleet
host; the refresh grant deliberately omits it. There is no audience environment
variable, so a bad or region-specific value cannot silently break either flow.

**Pinned by:** `tesla-auth-service.test.ts` persistence/product/import-failure
tests, `tesla-region.test.ts` `parseTesla421`, `tesla-client.test.ts`
`TeslaRegionError` cases, and the callback route's explicit `db-error` /
`fleet-api-failed` mappings.

## 6. Billing balances span seasonal rate changes

**Decision:** A bill's energy bucket is keyed by tariff name and TOU period name
for the entire requested billing window. Seasonal boundaries and append-only
versions with the same tariff name do not settle that energy bucket. Different
TOU periods and different tariff names remain separate.

**Why it exists:** Oakridge's September–October cycle had 27.471 kWh of summer
On-Peak surplus and 18.243 kWh of winter On-Peak deficit. Pricing those seasonal
balances independently produced $4.55649 owed despite a 9.228 kWh surplus. The
same 4¢ sell rate in both seasons makes the cycle credit $0.36912.

**Rate attribution:** Keep measured energy and historical buy/sell rates in their
original aggregation buckets. Offset opposing bucket balances proportionally;
price only the residual importing or exporting energy at those historical
rates. If several contributing rate buckets remain, this gives their
energy-weighted rate and is independent of input ordering. All-import or
all-export periods retain their original seasonal prices. This is the app's
estimate policy, not a model of additional utility fees or taxes.

**Guardrails:** Both `EnergyRepo.aggregateUsageByTOU` (web/mobile) and
`aggregateUsage` (TRMNL) call `priceBillUsage`. Do not reintroduce separate
seasonal settlement or reprice the entire cycle using today's configured rate.
Keep historical lookup maps across all tariff versions. Presentation layers sum
already-netted costs; they must not price raw seasonal balances themselves.

---

## Battery hold monitor claims and deadlines

`BatteryHold` remains the only hold lifecycle. A processing owner and 120-second
lease serialize monitor/manual restoration for a specific active hold id; Site
import/live claims stay separate. Release and terminal transitions compare the
owner, and restoration re-reads the active hold before touching Tesla. A stale
monitor snapshot must never restore a replacement hold on the same site.

Persist `restore_attempted_at` and the existing `restore_reason` before sending a
restore command. A timeout is an uncertain outcome, even after an abort signal.
Keep that hold active, reconcile the observed reserve on subsequent checks, and
wait at least 15 minutes before a guarded resend when Tesla still reports the
target. An observed user reserve change still cancels automatic restoration.
Never clear uncertainty merely because the HTTP caller stopped waiting.
An explicit typed 401/403 command rejection is different: clear the attempt under
the current active owner so reauthentication permits an immediate retry. Keep
transport failures after token refresh distinct from the original 401; a retry
may have reached Tesla. Failed cleanup leaves the conservative marker intact.

The three-worker monitor uses per-hold clocks and checks deadlines before
history. Only recent valid history (latest sample within 20 minutes, excluding
future samples) can drive an early load-end restoration. Timer/Auto deadline
restoration and pending-command reconciliation do not depend on history.

Request-local I/O deadlines reach Fleet fetch/body reads, token endpoint failover,
refresh lock polling, rate-limit waits, and bounded database connections/queries.
Fleet requests also carry their own 8-second per-attempt deadline, so a caller
that forgets to establish an outer deadline still cannot hang on one host.
Shorter caller budgets must use `withIoDeadline`; a promise race only abandons
the result, leaving the Fleet call running until the backstop and risking
duplicate billable work after the claim is released.
Database timeout scopes use a separate small pool so shorter monitor waits do not
change ordinary queries. Guard connections arriving after cancellation before
issuing SQL. Failure telemetry and lease cleanup each have isolated budgets and
must never reject a worker or starve other sites. Token-refresh lock release and
atomic revocation also get an independent one-second cleanup scope, explicitly
without the aborted parent signal; if cleanup fails, lock expiry is the fallback.

See `docs/battery-hold-monitor-operations.md` for verified runtime/scheduler
configuration and the ten-site capacity measurements.

## Orphaned sites: cross-hardware dead-grant cleanup and purge order

Why `removeDeadMember` (and the daily `stale` query) count a live survivor on **any `Site` with the
same non-null `tesla_hardware_id`**, not only on the same `site_id`: when a seller's grant is already
dead before the buyer signs in, `commitDecision` creates a fresh `Site` for the buyer, so the seller
is the sole member of the old row and no same-`site_id` survivor ever exists. Without the hardware
join the dead membership, and the old `Site` with its history, would never leave. A sole owner whose
Powerwall nobody else has claimed still has no survivor on any row for that hardware, so their
membership and reconnect prompt are preserved.

Why `purgeOrphanedSites` deletes `EnergyDayArchive` **before** `Site`: `EnergyDaySummary` cascades
from its archive row, and deleting those first avoids the `EnergyDaySummary_tariff_id_fkey`
violation that the `Site` → `Tariff` cascade can otherwise hit depending on trigger order. The purge
also skips sites with an unexpired `BatteryHoldStartClaim` and requires `orphaned_at` older than 30
days, so a returning member (`orphaned_at` cleared on rejoin) is never purged. Design:
[`docs/superpowers/specs/2026-11-10-orphaned-site-cleanup-design.md`](docs/superpowers/specs/2026-11-10-orphaned-site-cleanup-design.md).

## Integration tokens are OAuth grants

Scripts such as `cmd/ecobee-aux` poll the billing endpoint from cron with a static `pwu_int_`
token. The OAuth 2.1 flow for AI apps does not suit them: every grant ends after 90 days however
often it refreshes, refresh tokens rotate on every use (a crash before saving the new one revokes
the grant), and its tokens are bound to the MCP resource. So scripts keep a static token, but it is
not a second security system: an integration token is an `OAuthGrant` of kind `token` with one
`OAuthGrantSite`, scope `billing:read`, resource `urn:pwusage:integrations:v1`, `max_expires_at`
of `'infinity'`, and one `OAuthToken` of kind `integration` holding its digest.

That gives one store, one bearer check (`authenticateGrantToken`, matching token kind and resource
so neither kind of token works on the other surface), one revocation path (`DELETE
/api/oauth/grants/[id]`), one Settings list (Connections), and "Sign out everywhere" covers both
through the shared `session_version` check. Do not split integration tokens back into their own
tables, and do not give them a non-URN resource that `resolveMcpResource` could accept. Read any
`max_expires_at` through `CASE WHEN isfinite(...)`: node-pg does not parse `infinity` as a `Date`.

## Day-record archive in R2: pointer rows, never-overwritten objects, delayed deletes

Why only the payload moves: `EnergyDayArchive` rows and their `EnergyDaySummary` rows stay in
Postgres, and an archived row just gains pointer columns (bucket, object, offset, length, checksum)
while `payload` becomes null. Everything that lists, filters or sums days (billing, analysis, the
cycle aggregates) keeps working on rows and summaries without touching R2; only the few readers that
need the 5-minute samples go through `resolveArchivedPayloads`. Moving whole rows would have forced
every query to learn about R2. Do not "finish the job" by moving summaries.

Why puts are conditional and keys carry revisions: `put` is create-only (`If-None-Match: *`), and an
existing key is never overwritten. A repack after a re-auth refetch writes a new `.{rev}` key and the
rows are repointed in one transaction, so a reader holding old offsets always finds the bytes it was
promised, and a crashed run leaves an orphan, not a corrupt object. A plain overwrite looks simpler
but turns every in-flight read and every retry into a race.

Why tombstones come from triggers, with a 90-day delay: an object becomes garbage when the last row
pointing at it is repointed or deleted, and many code paths do that (repack, year roll-up, account
deletion, orphan purge). A trigger on `EnergyDayArchive` records a tombstone whenever a pointer stops
being referenced, so no caller has to remember. The sweep deletes after 90 days (`TOMBSTONE_DELAY_DAYS`)
and re-checks references in SQL first, so a bad repoint or a restored database backup can still find its
bytes inside that window. Account deletion and orphan purge set `pwusage.archive_delete_now = 'on'`
(transaction-local) so their tombstones are `delete_now`: the person asked for the data to go, and the
delay would hold it for three more months. Those callers sweep right after commit, best effort.
They also delete every object under the deleted site's key prefix in the environment's own bucket (on Dev
only `dev/v1/{siteId}/`; copied prod-named objects go through their `delete_now` tombstones), since an
orphan from a failed archive run has no tombstone. Every archive pass first checks that the bucket matches the database (a dev-marked
database only ever gets the dev bucket and `dev/` prefix, and the dev bucket is never used with a prod
database, nor the prod bucket by name), so a misconfigured environment cannot sweep or write the wrong bucket.

Why one bucket per environment, and a Dev copy that carries objects: Prod and Dev have separate
buckets and credentials (the Dev copy's CI token can only read Prod's bucket), so a Dev bug or sweep can
never delete a Prod object. The Dev database is a copy of Prod, so its rows still point at Prod
objects; `copy-dev-archive-objects.ts` copies the referenced objects into the dev bucket under their
original Prod keys (no `dev/` prefix), rewrites only `archive_bucket` on the rows and sweeps dev keys
nothing references, and the scrub and the copy drop every tombstone naming the Prod bucket. The `dev/` prefix is only
for the archive writes Dev/beta makes itself. Without the copy Dev reads would reach into Prod, or fail. Giving Dev a
read-only Prod key instead would put that key in beta's environment; inlining payloads during the copy would spend
Dev's share of the Supabase quota and stop Dev exercising R2. Since payloads moved to R2 the Dev copy carries the
full day history (about 16 MB of rows and summaries), not a 45-day slice.

Why history reads go straight to R2, with no data cache in front: settled months used to be cached
per site-month in the Next data cache (`unstable_cache`, decoded JSON, 30 days) to save Supabase egress.
Once payloads moved to R2 that reason went away, and the cache cost more than it saved. A whole-history
read (about 1,100 days for Oakridge) was about 37 cache lookups of roughly 85 ms each, each returning
about 0.5 MB of JSON (around 10× the brotli bytes), plus about 120 ms of `JSON.parse`. The direct read is
one Postgres query for rows and pointers, then one ranged GET per archive object (a year roll-up is one
GET for a whole year, about 0.6 MB), then decode at about 0.13 ms a day. There is also nothing to
invalidate, so no write path can leave a stale month behind. `readEnergyHistoryDays` and
`readSolarHistoryDays` live in `history-day-reads.ts`. Re-add a cache
only if `readR2Ms` in Prod shows R2 is the bottleneck, and if you do, cache the compressed payloads, not
decoded JSON.

Why there is no second copy: Tesla re-import is the recovery path. Day records come from Tesla's
history, so a lost or corrupt object is repaired by refetching those days; the read path checks the
checksum and reports the failure instead of serving wrong numbers. Sites whose Tesla access was revoked
cannot be refetched, so their days recover when the owner signs in again (`findReauthRefetchDays`).
A second bucket would double the cost and the credentials to guard against a case Tesla already covers.

Why the hourly pass is gated by a database check plus a daily floor: most hours have nothing to do (a
month settles once a month), so `archive_history_due()` lets pg_cron call the app only for work it can
see in the database (a settled month still inline, a re-authorized refetch, a due tombstone) or when
the route's own `ArchiveHistorySchedule.next_run_at` has passed. Those checks copy the pass's candidate
queries, which can drift, so they are not trusted alone: a pass with work asks for the next slot (roll-ups,
year files and compaction follow archived months), and an idle pass still asks again 23 hours later.
Drift can delay work by a day but never lose it. Don't replace the floor with more copied checks; the
year-file digest in particular reads every day row (about 0.4 s on Prod in Dec 2026, growing with
history), against about 60 ms for the gate's checks.

## Settled-year day files: validity by row digest, not invalidation hooks

Settled site-years are also written as gzipped `/days` day-record files in R2
(`src/lib/history-archive/day-year-files.ts`, spec
`docs/superpowers/specs/2026-11-30-day-year-files-design.md`) so phones can download years through
short-lived presigned links. Each `SiteDayYearFile` row stores an md5 digest of the year's rows
(day start, status, payload checksum, fetch time, and the settled flag that drives an empty day's
`final`), and the manifest lists a file only while that digest still matches the rows, computed in
the same query. No write path (heal, refetch, re-import, re-auth refetch, account re-authorization)
has to invalidate anything, and a missed hook cannot serve stale days. Don't swap this for a
"dirty" flag set by writers. `YEAR_FILE_SCHEMA` is part of the digest: bump it whenever
`dayRecordJson`, the decoder or the body shape changes, and every file is rebuilt.

Each build takes a per site-year transaction advisory lock (`pg_try_advisory_xact_lock`) twice: once to
publish (put and row upsert, committed), and once to clean up (delete keys the committed row doesn't
reference). It must be transaction-scoped, because Prod connects through Supavisor in transaction mode,
where a session lock and its unlock can land on different backends. Clean up only after the commit,
so a failed commit can't delete the object the row still names. Without the lock, one pass's cleanup could delete the object another pass had
just published, and the row (digest still matching) would keep serving a 404. Phones count only
`final` days as covered by a file, so a day the server still retries is still filled.

Keys are content-addressed (`{yyyy}.{sha16}.json.gz`) and created with create-only puts, like
archive objects, so a signed link returns exactly the listed bytes or a 404. These files are
derived data. They're not referenced by `EnergyDayArchive`, so they have no tombstones. A rebuild
deletes the year's other keys after its row is recorded, account and site deletion remove the
whole `v1/{siteId}/` prefix, and the Prod→Dev copy carries each file to `dev/{key}` in the dev bucket and
repoints its row (the bytes are identical, so the digest stays valid), so beta tests Prod's files.

## History backfill: gated by quota and the archive, never on Dev

`/api/cron/backfill-history` (`src/lib/history-archive/backfill-history.ts`, spec
`docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md`) walks each site's day records
back to its first real data. Several parts look removable but are not:

- **It refuses a dev-marked database**, even though Dev's tokens are scrubbed. Dev and Prod share Tesla
  accounts, and a refresh from Dev would spend a single-use grant Prod still holds (see "Cross-instance
  claim pattern"). The flag alone is not enough: a copied env or a restored token must still not fetch.
- **It needs the archive on, and waits on the inline backlog and the database size.** A backfilled day is
  ≈ 2.8 KB inline until the archive pass moves its payload to R2, then ≈ 1.5 KB with its summaries (≈ 2.25 KB
  before the shared timelines below). The
  500 MB Supabase quota is shared by Prod and a Dev copy that carries the whole history, so every
  backfilled day costs twice. Don't drop the gates to "go faster"; raise the archive cadence instead.
- **Backfilled days take the ordinary path** (heal → month object → year roll-up → year file). No
  special archive or year-file case exists for them, so none can drift.
- **The walk ends at the first real data and records it** in `Site.history_backfill_from`, which only
  ever moves later: at the history start, or after 60 days below the oldest day with samples (a
  pre-provisioning gap or a wrong install date). Settled empty days are never re-planned, so a finished
  site costs no Tesla calls.
- **Only Tesla's empty answers count, never the cursor.** `/days`, the year manifest and archive heal
  all start at that boundary, and nothing moves it earlier again, so a boundary set too late hides
  history for good. The 60-day stop counts `empty` records. A slice skipped after repeated failures
  moves the cursor but writes nothing, so it can't fake an empty run. The boundary is recorded only
  when every day below it has a record, and unverified days send the walk back to its start (bounded
  revisits) before it finishes. Don't "simplify" this to cursor arithmetic (Codex P1 on #516).

## Day rows: shared timelines, no projection once archived

`EnergyDayArchive` rows point at their segment timeline in `DayAttribution` by `attribution_id`, and an
archived row keeps no latest-sample projection (spec
`docs/superpowers/specs/2026-12-01-day-row-footprint-design.md`). Together that took an archived day from
≈ 2.25 KB to ≈ 1.5 KB before the history backfill.

- **The id is a content hash, not a sequence.** It's the first 8 bytes of SHA-256 over the jsonb text, so the
  same timeline has the same id in Prod, in every Dev copy and in a dev-history snapshot. A sequence would
  need remapping on every copy or restore, and an id Dev wrote could later name a different Prod timeline.
  `intern_day_attribution` raises on a collision instead of sharing the wrong timeline.
- **Read a timeline only through `day_attribution_of(attribution, attribution_id)`** (`DAY_ATTRIBUTION_SQL`
  in TypeScript). Older rows and legacy `v1-conversion:` timelines (one per day, so sharing saves nothing)
  stay inline, and the digest functions hash whichever form a row has.
- **The schema change only expands; the cron compacts.** The old code keeps running between the migration
  and the deploy, so the migration rewrites no row. `compactDayRows` in the archive pass moves existing rows
  over in bounded, resumable batches. Don't fold the backfill into a migration.
- **Checksums move to `bytea` by expand-then-contract, never in place** (spec "Checksums as bytea",
  migration `20261201125931_day_checksums_bytea.sql`). Converting a column's type in place would break the
  old code's reads and writes during the minutes between migration and deploy, and rewrites the table.
  Each of the four checksums (`checksum`, `payload_checksum`, `metadata_checksum`, `latest_checksum`) now has
  a nullable `*_bin` twin:
  - **Code works in hex; SQL touches a twin in two helpers.** `checksumHexSql` reads the twin as hex when set,
    else the hex column; `hexToBinSql` writes it. So the `/days` ETag, the year-file digest and the
    latest-projection digest (which hashes the payload checksum's hex text) are byte-identical in every
    state, and no year file rebuilds or client cache busts. Pin new readers to the helper, not to a column.
  - **A twin is NULL or exactly its hex column's bytes,** enforced by `EnergyDayArchive_*_bin_check`. A
    writer that edits only one form fails loudly instead of leaving a stale twin that readers prefer. Every
    writer (`replaceDay`, `attachArchivePointers`, `compactDayRows`, `convertDayChecksums`) sets both.
  - **The cron converts, the migration doesn't.** `convertDayChecksums` fills twins in bounded, resumable
    batches, same shape as `compactDayRows`. Rows the old code writes during the deploy window are hex-only
    and picked up the same way.
  - **The binary-write deployment precedes the column drop.** CI applies migrations before deploying
    the app. The compatibility migration fills any final unconverted rows and installs a trigger that
    mirrors binary inserts and archive compaction into the hex columns. The new app uses only the
    binary columns and retires the conversion cron step. Once this version is serving production
    traffic, the contract can drop the hex columns and trigger without breaking the running app.
  - **The column-drop migration guards and rewrites the table.** It checks every binary checksum
    against its hex value while holding the table lock, preserves the empty-day and metadata checks,
    and rewrites the table to reclaim space from existing rows. The verifier functions still hash
    the canonical hex text where the digest format requires it.

## Solar analysis: Savings cached per billing cycle, keyed by the battery carry

The solar-analysis refresh caches Savings one billing cycle at a time
(`src/lib/solar-analysis-savings.ts`, `SolarAnalysisSnapshot.savings_cycles`; spec
`docs/superpowers/specs/2026-12-01-solar-analysis-checkpoints-design.md`) so 8+ years stay under the
60 s Hobby cap. Each piece looks reducible; none is.

- **The cycle is the smallest exact unit, not the year.** A cycle's costs come from `BillPricing.costs`
  over its buckets' net energy, which is not linear in days, and floating-point sums depend on order.
  Pricing part of a cycle and merging changes the result, so cycles that cross Jan 1 are never split.
  Published Savings must equal `savings_evaluate` over all days bit for bit; the Postgres harness
  (`solar-analysis-service.postgres.test.ts`) checks that.
- **The battery carry is part of the key.** The fixed-rate battery scenario simulates the Powerwall's
  charge from day to day, so a cycle depends on every earlier day through `(startDay, stateWh)`. The
  key holds the exact carry entering the cycle; a match on days and prices with a different carry is
  re-priced. Quantizing the state, or keying on the previous cycle's key, would break exactness or
  re-price everything after any change. In practice the state lands on the same value within a cycle
  or two (a one-day change re-priced 2 of 106 cycles in the harness).
- **Keys come from row-metadata digests read before any day.** `readMonthDigests` hashes each
  site-local month's rows (start, status, slots, payload checksum, fetch time). Reading keys first means
  a day changing mid-run can leave newer numbers under an older key, which misses on the next refresh.
  Don't derive keys from the days read, which forces reading every day again.
- **The pricing key hashes the timeline's pricing inputs, not the whole timeline.** Periods, reference
  periods, battery, holidays, time zone, billing day and the Powerwall install day. `teslaSync`,
  `reattribution` and the cost figures can change without changing prices. Savings prices raw flows
  directly against the timeline, so an attribution-only rewrite needs no re-price. `holidayDates`
  covers only this year and next, so every cycle re-prices once a year when it rolls over.
- **A partial refresh is a checkpoint, never a snapshot.** The worker schedules work against a time budget
  and saves the caches for a later cron invocation. The published snapshot and revision stay as they were.
  Savings can price one cycle past the budget so Solar Health's current year (≈ 20 s on Vercel) can't
  starve it forever.
  A health year with no usable samples is also checkpointed so the next run can move past it.
- **Solar Health covers completed months only.** It is watched over months and changes slowly, so the
  refresh leaves the current site-local month out of its digests and days, and finishes as of the
  month's start. The current year's cache key then holds until the month ends; before Dec 2026 today's
  changing reading recomputed that year (≈ 22 s) on every hourly refresh, most of the job's compute.
  Savings still follows the current month. When a year is computed, the refresh records every month's
  factor in `SolarHealthMonth` (the trend spans all stored history, so past months fill on the first
  write) and the overall score on the latest month's row, building monthly checkpoints over time.
- **Year day files are a read path, not a cache.** A year is read from its `SiteDayYearFile` only while
  the file's digest matches the year's rows (`readCurrentYearFiles`); its flow slots are exactly what the
  core reads from the day reader (`-0` aside, which JSON drops). Any read failure falls back.

## Web SiteStore: a module registry, streamed hydration and cached power

The web `SiteStore` (`cmd/next-app/src/lib/site-store/`) is a per-site module registry read with
`useSyncExternalStore`, not a React context: the header strip that polls it lives in the root
layout, outside `/site/[id]/layout.tsx`, and must share the instance the layout hydrates. Only the
browser creates stores (`getSiteStore` throws on the server); module state on the server would be
shared between requests and users.

The layout hands the provider a promise, so the page renders without waiting for the store's read
(day records, cycle balances, stored reading); the read checks `verifySiteAccess` before touching
cached site data, is memoized with React `cache()` so `/site/[id]/live` shares the same read,
and never calls Tesla. The poll uses `GET /power?cached=1`, not the forced default, so open tabs
go through the live-refresh claim (§1) instead of each forcing a Tesla read, and midnight
rollovers in `tick()` use the same unforced `refreshToday()` path. Headroom and `/site/[id]/live`'s
today-only energy views (totals, chart rows, period table, stale-reading fallback, Sankey SVGs) are
derived in the browser from the store's primitives; headroom is unknown once the site day rolls
past the server rollup rather than guessed. `/site/[id]/live` no longer runs its own server refresh
loop: its `billSummary` (`loadTiming` and cycle status) seeds from `readCurrentBilling` and
revalidates through `GET /api/site/[id]/bill-summary` on `todayEtag`, period, day/cycle, or
visibility changes. Smart Shift and Estimated Bill stay server-evaluated because the web WASM
(`lib/pwusage-core-wasm.ts`) uses `node:wasi` and month-so-far bills stay server-authoritative
(§2, §6). Design:
[modular API and SiteStore](docs/plans/2026-12-02-modular-api-and-site-store-design.md).
