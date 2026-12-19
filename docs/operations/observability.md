# Production observability

pwusage exports selected structured server events to Axiom directly using
`@axiomhq/js`. This works on Vercel Hobby without a paid log drain. It does not
copy arbitrary `console` output, build/platform logs, or iOS logs.

## Configuration

Set these server-only Vercel environment variables for **Production**:

- `AXIOM_TOKEN`: API token with ingest permission for the dataset only.
- `AXIOM_DATASET`: `pwusage` (or your chosen dataset name).

Do not use `NEXT_PUBLIC_` names. Export is enabled only when `VERCEL_ENV` is
`production` and both values are nonempty. Preview, local development, and
maintenance scripts keep console logging. Changing configuration takes effect
on the next deployment. This SDK's default endpoint targets Axiom's US East
region; a dataset in another edge region needs matching SDK edge configuration.

## Coverage

- `/api/trmnl/markup` (GET and POST): request outcome/duration, reauthentication
  screens, inline live-refresh failures, background refresh exceptions.
- `/api/site/[id]/power` and `/api/site/[id]/days/today/refresh`: request outcome/duration, today's
  refresh outcome (`mobile.history.checked`) and Tesla refresh events.
- `/api/site/[id]/activity` (POST): request outcome/duration only (no success event). The
  web dashboard counts the same day without a route, so a failed count or scan start shows up as
  `site.activity.failed` (`warn`, `siteId` and the error) from either path.
- `/api/site/[id]/history/access` (GET): request outcome/duration only. Read-only: it never counts a day
  or starts a scan; the loading card polls it every 90 seconds while the tab is visible.
- `/api/site/[id]/history/opt-in` (POST): request outcome/duration. `site.history.opted-in` (`info`,
  `siteId` and `activeDays`) when the opt-in sets the column; a retry or a site not in the `available`
  state logs nothing.
- `/auth/tesla-callback`: sign-in outcome, request completion/redirect/failure.
  With accounts on, `tesla.sign-in.mobile-rejected` (`warn`, `loginId`, `reason: confirmed_account`) is a plain
  Tesla sign-in from an old app build to an account that signs in by email or passkey; a steady stream after
  launch means old builds are still out there (the minimum app version stops them at the API).
- Two Tesla apps (`Authentication.md` "Two Tesla apps"): `teslaApp` is a top-level field on
  `tesla.sign-in.started` (the consent app), `tesla.sign-in.callback` and `tesla.sign-in.result`
  (the attempt's app; `tesla:pwusage` when the attempt predates it), and on every `tesla.refresh.*`
  event from a claimed refresh, including the token-endpoint events (the row's raw
  `connection_client`, so an unknown value is visible). `tesla.sign-in.misconfigured` (`error`)
  replaces the old console messages when the consent app is unknown (`reason: unknown_consent_app`)
  or its client id/secret is missing (`reason: missing_credentials`, `teslaApp`, and on the
  callback `missing: client_id | client_secret | both`). Sign-in then fails with "Server
  misconfigured" (web) or `login_unavailable` (iOS).
- Domain move carry-over (`Authentication.md` "Domain move and carry-over"): `accounts.carryover.issued`
  (`account` fingerprint; old host, `/carry-over/issue`), `accounts.carryover.redeemed` (`account`; new host,
  `/carry-over/finish`) and `accounts.carryover.rejected` (`reason`: `no_session` from issue; `unknown`, `used`,
  `expired`, `nonce_mismatch` or `stale_session` from finish, and `unknown` also for a missing code; `error` from any hop
  when the database fails, with an `accounts.carryover.failed` event carrying `errorName`/`errorCode` only). Fingerprints only: never a code, nonce, path or
  address. Healthy traffic has `issued` close to `redeemed`. Monitored by **Domain move carry-over rejected** (see the account
  monitors below); `issued` without `redeemed` is a manual check. On beta, read the Preview logs:
  `vercel --scope <team> logs --project <project> --environment preview -j`.
- `trmnl.markup.email-paused` (`installation`): once per device poll answered with the "Confirm your email" QR
  screen because the installing account has no confirmed email.
- All `/api/cron/*` routes: request outcomes, job summaries and failures. Rejected auth checks emit
  `cron.unauthorized` (`warn`, in `data`: `hasAuthHeader`, `hasBearerScheme`, `cronAuthConfigured`,
  plus optional `userAgent`, `country`, `region` and HMAC-hashed `sourceIpHash` — never raw IPs or
  the `Authorization` header value).
- Email (`docs/operations/email.md`): `email.send.*` (Resend accepted, suppressed, quota exceeded,
  failed, unconfigured), `email.delivery.*` (delivered, delayed, bounced, complained, failed,
  suppressed, from the verified `/api/webhooks/resend` webhook) and `email.webhook.*` (rejected,
  unconfigured). Fields are `category`, `resendId` and bounce type only; never an address,
  subject or body.
- Accounts (`Authentication.md` "Emailed sign-in and passkeys"): `auth.email.requested`
  (`purpose`, `outcome`: `sent`, `suppressed`, `failed`, `quota_exceeded`, `rate_limited`, `invalid`),
  `auth.email.verified` (`purpose`, `proof`, `match`: `confirmed_email`, `tesla_email`, `created`),
  `auth.email.verify-failed` (`proof`, `reason`: `invalid`, `unknown`, `expired`, `used`, `bad_secret`,
  `too_many_attempts`, `wrong_purpose`, `inactive_account`), `auth.email.changed`,
  `auth.email.change-failed` (`reason` adds `wrong_account`, `account_missing`, `email_in_use`),
  `auth.email.change-notice-failed` (`outcome` is `failed`, `quota_exceeded` or `error`), `auth.session.issued` (`method`, `siteCount`; `method` is `carry-over` for a session carried from the old host),
  `auth.passkey.notice-failed` (`outcome` is `failed`, `quota_exceeded` or `error`),
  `auth.passkey.registered`, `auth.passkey.signed-in`, `auth.passkey.removed` and
  `auth.passkey.failed` (`stage`: `register` or `authenticate`; `reason`: `unknown_credential`,
  `verification`, `no_confirmed_email`). Missing cookies are rejected without a challenge lookup.
  The passkey stays registered if the `passkey_added` email fails.
  Invalid, expired or reused challenges emit `auth.passkey.challenge-rejected` (`stage`) at info level
  and do not trigger the failure monitor. `auth_rate_limit.error` indicates a counter read failure. Fields are enums and the hashed `account` fingerprint; never an address, IP, code,
  token or credential id. `event`, `method`, `outcome` and `reason` are top-level. See the field list below for other exceptions.
- Mobile connect tickets (`/api/mobile/connect-ticket`, `Authentication.md` "Emailed sign-in and passkeys"):
  `accounts.mobile-connect-ticket.issued` (`account` fingerprint; the signed-in iOS app asks for a ticket to open
  the Tesla login sheet), `accounts.mobile-connect-ticket.redeemed` (`account`) and
  `accounts.mobile-connect-ticket.rejected` (`reason`: `unknown`, `used`, `expired` or `stale_session`). Tickets are
  single-use, valid for ten minutes and limited to 20 an hour per account (`auth_rate_limit.error` if the counter fails); the app's own logging never records the raw ticket (it does appear in the `/login` request URL in platform request logs, short-lived and single-use). Monitored by **App Tesla connect tickets rejected**; `rejected` with
  `stale_session` or `expired` spikes point at the sheet opening late, and `issued` without `redeemed` at the Tesla
  login never binding.
- Tesla refreshes inside those routes: start/success/failure, lock contention,
  token endpoint rejection (host, HTTP status, allowlisted OAuth error code),
  credential persistence and committed auth revocation.
- Account verification: cron start, batch size, checks started/checking/completed,
  recently-active skips, and interrupted checks. Each check has an independent
  `verificationId`; checking/results include the selected `siteId`. Batch-selected
  state is explicitly named `selectedAuthStatus`, `selectedIsActive`, and
  `selectedLastCheckedAt`; it is a snapshot, not a fresh DB read. Results include
  `outcome`, a fixed `reason`, and `durationMs`. User IDs (which can be emails)
  and credentials are not included.
  Interrupted checks also identify the failed `phase` (site lookup, client
  construction, live status, or status write); failed writes do not report a
  completed account transition.
- Refresh waiters: `tesla.refresh.wait-revoked`, `wait-completed`, and
  `wait-timeout` identify the site, observed auth status where available, and
  elapsed `waitedMs`. A waiter observing revoked credentials throws a terminal
  `TeslaAuthError`, preserving inactivity through account verification.
- Gap healing: `cron.heal-gaps.started`, per-site `cron.heal-gaps.site.started`
  and `cron.heal-gaps.site` results, plus the batch completion/failure. Start
  and result checkpoints export during the run so a later timeout does not
  discard all earlier progress. Results include `outcome` and, when known,
  `processedWindows` / `totalWindows`. Each site event includes `recovering`,
  `authLostAt`, `authRestoredAt`, `windowStart` and `windowEnd` (UTC ISO strings).
  The timestamps are the DB's last recorded outage, not new transitions per
  cron run. Repeated snapshots must not be counted as repeated losses/restores.

## History repair after re-authentication

The existing `heal-gaps-trigger` calls `/api/cron/heal-gaps` every two hours.
Sites qualify after live use within seven days **or** after their last recorded
auth outage ended within 14 days. Both paths require an active owner, a refresh
token and a non-revoked auth status; the recovery path also requires an `active`
status and a restore timestamp later than the loss timestamp. A recovered site
does not need a web, iOS or TRMNL live refresh to enter the next cron run.

The existing planner extends the audit to the site-local loss day, clamps it to
installation, and keeps old open records eligible for 14 days after recovery.
Today belongs to live refresh. Settled complete, gapped and empty records remain
settled; this is not a forced re-import of all outage days. Repair imports at
most three day windows per site per run with a shared 35-second work budget,
50-second I/O deadline, and the existing per-site import locks. Remaining work
is re-planned from stored coverage on the next run, least-recently-imported sites
first. No new schedule or production migration is needed.

Monitor `recovering=true` site results: `partial` means more planned work remains,
`busy` means another import owns the lock, `no-tokens` / `error` means the attempt
could not proceed. A start without a result can indicate an interrupted run.
`complete` means no more planned imports in that audit range, not that every
five-minute slot exists; settled gaps may remain. Recovered sites whose counted
window is already full emit a zero-work complete result without loading tokens
or fetching Tesla. Timestamp snapshots can include estimated loss dates from the
initial migration backfill, and describe only the most recent outage. Recovery
attempts beyond 14 days and general new-site history onboarding remain separate
work; this change does not persist an indefinite recovery queue.

```apl
['pwusage']
| where environment == 'production' and event == 'cron.heal-gaps.site'
| where recovering == true
| order by _time desc
| project _time, siteId, authLostAt, authRestoredAt, outcome,
    processedWindows, totalWindows, windowStart=['data']['windowStart'],
    windowEnd=['data']['windowEnd'], requestId
```

The new fields appear in Axiom after deploying this code and running the cron.

## Event context

`src/lib/observability.ts` uses AsyncLocalStorage to attach `requestId`, route,
method, environment, deployment and commit. Authorized site context is attached
where available; refresh events also carry their specific `siteId` explicitly.
Multi-site sign-ins and archive/heal/restore cron jobs include `siteIds` and
`siteCount`; a single known site also gets `siteId`. Site lists are capped at 100.
Global user checks and activity-delivery summaries may have no site identity.
Unknown or unauthorized requests retain request IDs without trusting query
parameters as authenticated site identities.
No new database queries or Tesla calls are needed for telemetry.

### Top-level fields and the `data` map

The Axiom dataset has a fixed field limit (256 on the current plan), so only a
fixed set of fields are their own columns: the request context above, common
outcomes (`status`, `durationMs`, `outcome`, `reason`, `error`, `errorCode`) and
the fields the production dashboard and monitors filter on. `TOP_LEVEL_FIELDS`
in `src/lib/observability.ts` is the list. Every other field an event logs goes
under `data`, which is configured as a **map field** in Axiom, so new events do
not add columns. Query those fields with index notation, for example
`['data']['windowStart']` or `toint(['data']['summary']['failed'])`.

Add a field to `TOP_LEVEL_FIELDS` only when a monitor or dashboard needs it as a
column. If the `data` map field is ever missing from a dataset, create it
(Datasets → More → Create map field) before deploying; otherwise Axiom flattens
each nested key into its own `data.*` column.

Events use fixed names and explicit fields. Request headers, URLs, query strings,
response bodies and auth payloads are not collected. Error objects export only
name/code/status/cause, deliberately omitting messages and stacks because
upstream errors may contain credentials. Nested sensitive field names are
redacted. Avoid passing raw upstream strings to `logEvent`.

## Delivery and limits

Events are mirrored to Vercel runtime logs and exported in per-request batches
with Next.js `after()`. This keeps delivery off the response path and binds it to
the serverless invocation. Events emitted by background `after()` work schedule
a further lifecycle-bound batch; concurrent requests do not share buffers.
The check-users cron also starts nonblocking export checkpoints at cron start,
before each site's verification, and after each result/interruption. These send
buffered events immediately while `after()` retains lifecycle ownership, so
partial progress can reach Axiom even when a later operation times out. The
existing network deadline, redaction, and per-invocation event cap still apply;
checkpoints do not guarantee delivery or increase the cap.

Each invocation exports at most 200 events, plus its closing `request.*` or `page.*` event, which is
always exported and carries `['data']['droppedEvents']` when the cap left events out; arrays, object depth, field counts and
string length are bounded. Export uses a 2.5-second shared network deadline per
batch (SDK retry delays can add time). Delivery is best effort: function timeouts,
network errors, rate limits and quota exhaustion can lose Axiom events. These
failures never change the business response; a count-only diagnostic remains in
runtime logs. Events are not queued in Postgres or retried on a later invocation.
Axiom failure responses and credentials are never included in diagnostics.

## Verify after production deployment

1. Open Axiom's dataset stream for `pwusage`.
2. Make an ordinary authorized Today/live-data request or let TRMNL poll.
3. Confirm `request.completed` with the expected `route`, `environment`,
   `deployment`, `durationMs`, and `requestId`.
4. Search the same request ID to correlate its Tesla/TRMNL events. Token refresh
   events appear only when a refresh is actually needed; do not force a refresh
   merely to test logging.
5. Let a scheduled cron execute and check its `request.completed` and job event.
   A disabled cleanup job or idle activity delivery may only emit completion.

Example APL queries (adjust dataset name if needed):

```apl
['pwusage']
| where level in ('warn', 'error')
| sort by _time desc
```

```apl
['pwusage']
| where event == 'tesla.refresh.state-changed' and toState == 'reconnect_required'
| summarize count() by bin(_time, 15m), siteId
```

To trace account verification and refresh-lock decisions together:

```apl
['pwusage']
| where route == '/api/cron/check-users'
| where event startswith 'tesla.user-verification.'
    or event startswith 'tesla.refresh.'
    or event == 'tesla.auth.revoked'
    or event == 'tesla.token-endpoint.rejected'
| sort by _time asc
```

Use `requestId` to follow the entire cron invocation and `verificationId` to
pair a user's start and outcome. Use `siteId` on checking/results to correlate
TRMNL polls. An `outcome='error'` with `reason='transient-failure'` records the
connection-health failure without changing account eligibility. Confirmed refresh
rejection is recorded separately by `tesla.refresh.state-changed` with
`toState='reconnect_required'`; a generic Fleet rejection is not proof of revocation.
If only a start/checking checkpoint exists, inspect platform timeouts and the
count-only export-failure diagnostics before assuming the account changed state.

## Billing integration usage

Count `request.completed` events for the billing endpoint. Group authorized
polls by `grantId` and `siteId` to find an unusually busy integration token.
Compare `200` with `304` to see how often polls transfer a new bill. A spike
in `401` responses shows rejected tokens, which have no grant ID.
A `403` identifies a valid token whose grant lacks `billing:read`.

```apl
['pwusage']
| where route == '/api/integrations/v1/billing' and event == 'request.completed'
| summarize count() by bin(_time, 5m), siteId, grantId, status
```

For costly polls, filter for `integration.billing.refresh` and group by
`status` and `siteId`. The event reports the age of the prior stored sample
in `['data']['ageMs']`. Use `requestId` to correlate it with the request completion.

### Axiom Personal monitor budget

All three slots are in use. Edit a matching group when adding a rule. The APL files
below reflect the 2026-12-18 configuration including the [Battery Saver rule](#battery-saver-restoration-watchdog). Deploying the app does not update Axiom.
Each threshold monitor sends email when `breached >= 1` grouped by `rule` after one check.
Each union branch keeps its own lookback and threshold. The outer range must cover the longest branch.

| Monitor and saved query | Interval | Range | Coverage |
| --- | --- | --- | --- |
| [Service failures](service-failures.apl) | 5 min | 45 min | Bill shadow, cron failures, email sends, quota and webhook, TRMNL, Tesla revocations, lease, persistence and sign-in configuration |
| [Auth and account health](auth-and-account-health.apl) | 15 min | 2 h | Auth abuse, application health, account changes, connect tickets, carry-over, passkeys, code guessing, email delivery, Tesla disconnect and refresh by app |
| [Cron heartbeat and daily email cap](heartbeat-and-email-cap.apl) | 60 min | 26 h | Missing scheduled jobs and daily sends |

Verify both normal and simulated failure results in Explore before saving a change.
Keep the email notifier and monitor IDs so the Production Health dashboard stays connected.
Check query compute after edits. The Personal plan includes 10 GB-hours per month.

Tesla app rules

| Rule | APL condition | Why |
| --- | --- | --- |
| Tesla sign-in misconfigured | any `event == "tesla.sign-in.misconfigured"` in 5 min | every sign-in is failing: a missing or wrong `TESLA_CONSENT_APP` / client id / secret |
| Tesla refresh failures by app | `tesla.refresh.failed` where `outcome in ("configuration_rejected", "not_dispatched")`, `summarize count() by teslaApp`, alert on any in 1 h | one app's credentials are wrong (for example `TESLA_GRIDSQUIRREL_SECRET`), which otherwise looks like a general refresh problem |

For a spike in ordinary refresh failures, group `tesla.refresh.failed` by `teslaApp` and
`outcome` first: a failure confined to one app points at that app's credentials or Tesla's
side of that app.

Migration progress (who still refreshes with the old app) is a database question, not a log
one. Run it on production with the read-only role:

```sql
SELECT connection_client, count(*) AS accounts,
       count(*) FILTER (WHERE is_active AND tesla_refresh_state = 'ready') AS usable
FROM "User" GROUP BY connection_client ORDER BY connection_client;
```

Email rules

| Rule | Condition | Why |
| --- | --- | --- |
| Email send failures | any `email.send.failed` or `email.send.unconfigured` in 15 min | key, domain or Resend outage |
| Email quota | any `email.send.quota-exceeded` | sign-in codes have stopped |
| Email near daily cap | >= 80 `email.send.sent` in the current UTC day | warning before the 100/day cap |
| Bounces and complaints | any `email.delivery.bounced` (Permanent) or `email.delivery.complained` in 1 h | dead address or spam flagging; protects the sending reputation |
| Silent non-delivery | `email.send.sent` with no matching `email.delivery.delivered` (same `resendId`) after 30 min | sent but lost or held; also catches a dead webhook |
| Webhook rejected | any `email.webhook.rejected` or `email.webhook.unconfigured` | secret mismatch, or an endpoint under probing |

Email event fields (`category`, `resendId`, `bounceType`, `bounceSubType`) live in the `data` map, so query them as `['data']['resendId']`, `['data']['bounceType']` and so on. None is a top-level column, because no monitor filters on them as one. The conditions above use the short names.

Account rules run every 15 minutes over one hour. Email and passkey sign-in events require `ACCOUNTS_SIGN_IN`. Other production signals work before launch. Preview logs stay out of Axiom. `reason` and `outcome` are top-level fields; `stage` is in the `data` map:

| Rule | Condition | Why |
| --- | --- | --- |
| Sign-in code guessing | `auth.email.verify-failed` with `reason == 'too_many_attempts'`, 10 or more in 1 h | someone is exhausting codes on live challenges |
| Auth abuse and production health | Any [signal below](#auth-abuse-and-production-health) | Check the signal group in the alert |
| Passkey failures | `auth.passkey.failed`, 10 or more in 1 h, `summarize count() by ['data']['stage']` | a broken ceremony, wrong `WEBAUTHN_RP_ID`, or probing |
| Tesla disconnect failures | `account.tesla.disconnect` with `outcome == 'failed'`, any in 1 h | see [Tesla disconnect](#tesla-disconnect) |
| Account fold failures | any `accounts.fold.failed` in 1 h | a Tesla login could not be folded into an email account; check `['data']['stage']` |
| Domain move carry-over rejected | `accounts.carryover.rejected` with `reason in ('nonce_mismatch', 'stale_session', 'error')`, 5 or more in 1 h | the move is signing people out |
| App Tesla connect tickets rejected | any `accounts.mobile-connect-ticket.rejected`, 5 or more in 1 h | the app's Tesla sheet opens late or never binds |

Not monitored yet: `issued` without `redeemed` for carry-overs and connect tickets. Compare the two
counts by hand after launch.

The fifth wrong code emits `too_many_attempts` immediately. Further tries against that locked challenge
also count toward the event threshold. Malformed addresses are rejected before
sending. Investigate provider `validation_error` responses too, since they can reflect sender configuration.

Operator first check for any of these: group the same event by `reason` (or `outcome`
for `auth.email.requested`) over the window. A spike in `unknown_credential` can indicate probing or deleted passkeys.
For `verification` failures, check the RP ID and origin. `quota_exceeded` is the Resend cap
(see the email monitors). Look at the `account` fingerprint to see whether one account is involved.

If a new account gets `auth.session.rejected` with reason `revoked-session` immediately after
`auth.session.issued`, check the session version and compare the application and database clocks.
A second boundary between the two readings can put the session origin before account creation.
Keep the creation check in place to reject old sessions after account deletion and recreation.

The near-cap rule counts only production sends that reach Axiom. Resend's 100/day cap is per Resend account and also counts beta (Preview) and script sends, which do not reach Axiom. Treat 80 as an early warning, not an exact count.

### Auth abuse and production health

The **Security & Authentication** dashboard shows independent event totals. Page renders include
returning visitors. Delivery callbacks can arrive late or lack a category. Use a full UTC day
for the daily cap panel and check Resend for remaining quota. Use a short range for investigations.

The Auth and account health monitor evaluates this rule every 15 minutes over one hour. The alert names all matching signals.
The 20-minute windows overlap to catch bursts across checks. Auth covers instrumented auth,
account, OAuth and mobile connect ticket routes.

| Signal | Trigger | First check |
| --- | --- | --- |
| `counter-failure` | Any `auth_rate_limit.error` in 1 h | Check the migration immediately for `bypassed` (missing table, requests allowed). For `unavailable`, check database health and 503s. |
| `telemetry-silent` | Zero production events in 1 h | Compare uptime runs with runtime export warnings, Axiom usage and ingestion. Query exhaustion can also stop the monitor itself. |
| `email-limits` | 20 rate-limited email requests in 1 h | Compare address and IP buckets. |
| `auth-errors`, `app-errors` | 3 auth or 5 total failures in 20 min | Group 5xx and thrown route/page failures by deployment and route. Check database and provider status. |
| `auth-volume`, `429s`, `rejections` | 100 completed auth requests, 10 auth 429s or 20 auth 400/403/404 responses in 20 min | Check retries, route, feature flags and distinct sources. A signed-out status 401 is expected. |
| `invalid-grants`, `mail-burst` | 10 invalid OAuth grants or 20 sent challenge emails in 20 min | Look for integration retry loops or many targets and check the mail cap. |
| `no-verifications` | 10 sign-in emails sent 15–45 min ago and no sign-in verification in 45 min | Check delivery callbacks and failed proofs. This aggregate can miss partial outages. |
| `slow-auth` | Over 5% of at least 20 auth responses exceed 5 seconds in 20 min | Compare route p95 and deployment, then check database latency. |

Auth events use the existing `data` map. `sourceIpHash` and `subjectHash` are separate daily
HMACs with AUTH_SECRET, truncated to 96 bits and rotated at UTC midnight. Missing key or IP
omits the corresponding fingerprint. The subject is the normalized address once that bucket
is checked. `country` accepts a two-letter edge hint. `limit` identifies the refused bucket.
Treat these as pseudonymous hints. Shared networks and retries can resemble attacks.
Keep fingerprints out of public issues. No additional per-request events or database writes.
Export volume still scales with requests. Check usage before increasing frequency or retention.

**Independent uptime checks.** UptimeRobot Free checks two public URLs every five minutes.
The website check expects `<title>Grid Squirrel` at `https://pwusage.fm.rodeo/`.
The database health check expects `"status":"ok"` at `https://pwusage.fm.rodeo/api/health`.
Both send outage and recovery alerts to the account email and the Grid Squirrel uptime Discord integration. Check the incident details
and compare with Axiom failures by route and deployment. Keep UptimeRobot credentials
out of the repository and workflow. Update both URLs and the workflow origin at the domain move.

Run **Production uptime** manually in GitHub Actions for a second check with one retry.
It also verifies the signed-out 401 and checks the sign-in heading when the status
header advertises accounts. Once sign-in is enabled, add a UptimeRobot keyword check
for the sign-in page and verify a controlled sign-in reaches the dashboard.
Never generate production abuse to test thresholds.

For a dry run, copy the monitor query into Explore and override fields before aggregation
with synthetic values. Verify the matching signal and the clean baseline without ingesting fixtures.


Cron coverage today: **Cron job failures** alerts on any failed cron
request, 5xx or 401 (a `CRON_SECRET` mismatch). **Cron heartbeat
missing** alerts when `heal-gaps` (5 h), `archive-history` (26 h) or `check-users`
(26 h) has not completed a request. `heal-gaps` and `check-users` run on every tick;
`archive-history` runs at least once a day (its gate waits 23 hours after a pass with
nothing to do). Their silence means the shared pg_cron → pg_net → Vault URL path stopped. The gated jobs normally go
quiet when their queue is empty, so they are not heartbeat-monitored themselves.

References: https://axiom.co/docs/send-data/nextjs and
https://nextjs.org/docs/app/api-reference/functions/after.

For generation correlation, unique-account queries, safe cutover, and rollback, see
[Tesla refresh operations](../tesla-auth-remediation-operations.md).

### Tesla disconnect

The **Tesla disconnect failures** rule alerts on any
`account.tesla.disconnect` with top-level `outcome == "failed"` in one hour. A `battery_saver_active` outcome means the
server kept the credentials so Battery Saver can restore the reserve. Both `disconnected`
and `already_disconnected` mean the browser can show success.
Check the affected `User` row's `tesla_refresh_state`, `auth_status` and `tesla_disconnected_at`
first. The event includes `['data']['connectionClient']` when available and omits account identifiers.

## Contact sync

The daily [contact sync](email.md#contact-sync) reports `email.contact-sync.removals-blocked` in the
GitHub Actions log with `segmentSize` and `plannedRemovals`. This event stays in Actions. The job exits
with status 1 before any writes if the segment has more than 10 contacts and over half would be deleted.
Check the segment ID and compare the number of active, confirmed accounts in production with the segment
size before running the workflow again.

## Emergency controls

The [operator guide](incident-response.md#emergency-controls) lists the switches. Check `emergency.changed` for admin updates with actor fingerprint, control and paused state under data. Compare with the database audit, which also includes direct SQL. A rejected stale update returns 409. Check `emergency.blocked` for a deliberate pause and `emergency.read-failed` for an unavailable setting. Both include the control name. For Battery Saver starts see the separate event below.

Active in **Service failures** since 2026-12-19 UTC, within the three-monitor limit. The [control read failure rule](service-failures.apl) cleared on baseline data and breached on a query-only synthetic failure. Alert on any production `emergency.read-failed` in ten minutes. First check migration status, the singleton and database connectivity. Verify recovery with a fresh request. Expected integration 503s during a pause may appear in service error counts.

## Battery Saver start pause

Filter on `event == "battery-hold.start-blocked"`. The warning's `['data']['stage']` is `entry` before claiming or `dispatch` when the final lease renewal failed and the pause was observed. No Tesla write is initiated by either rejection. Check the [switch and outstanding claims](../battery-hold-monitor-operations.md#pause-new-battery-saver-starts) first. An unavailable database may produce a request failure instead.

Proposed alert, pending setup: notify operations on the first blocked start in a 5-minute window outside a planned pause. See the [independent restoration check](#battery-saver-restoration-watchdog) for existing holds.

## Battery Saver restoration watchdog

**Active since 2026-12-18.** After [PR #660](https://github.com/KevM/pwusage/pull/660) deployed, production emitted clean samples five minutes apart. The watchdog branch in [service-failures.apl](service-failures.apl) runs inside **Service failures**. All three monitor slots remain in use. If rolling back to a build without these events, remove just this branch and arrange manual coverage.

Every GET to `/api/health` checks active holds using database time, independently of pg_cron, the restore queue gate and Tesla. The existing external uptime probe normally calls it every five minutes. No commands or database mutations occur. An individual hold issue leaves the public availability response unchanged. The alert comes from Axiom, not the uptime keyword check.

- `battery-hold.watchdog.ok` means no thresholds were crossed, including an empty queue.
- `battery-hold.watchdog.overdue` includes only overlapping counts under `data`. **expired** means at least 10 minutes past the timer or Auto safety deadline. **stale** means 15 minutes without a recorded check, measured from creation if no check exists. **uncertain** means an unresolved restore attempt at least 10 minutes old. This warns before the 15-minute retry window when sampling allows. It does not override that window.
- `battery-hold.watchdog.failed` means the database or snapshot query failed. Missing or malformed check timestamps fall back to creation for null values or fail the query for invalid timestamp text.

The rule evaluates the latest sample in 15 minutes. A failed or overdue sample or no samples breaches. A newer clean sample clears it. Allow up to two five-minute intervals after a threshold for polling and evaluation, plus ingestion delay. A short transient can clear between evaluations. A clean database snapshot does not confirm the physical reserve.

**Triage.** Look at the latest watchdog event, then compare `cron.restore-reserve.site` warnings and completion events. For silence check UptimeRobot, the deployment, logging export and Axiom capacity. For query errors check database availability and the monitoring timestamps. For overdue holds follow the [Battery Saver incident procedure](incident-response.md#battery-saver). Inspect affected rows privately, including the current deadline, latest check, attempts and authorization. Never replay a command from the alert. Confirm recovery through the next clean sample and verify affected reserves independently.


### Controlled alert and recovery drill

1. Confirm the real rule is clear and the external probe is reporting. Save the live configuration privately and check the email notifier. Arrange a recipient to confirm both messages.
2. In Explore, add a separate union branch labeled `DRILL ONLY` to the live query. Within that branch only, treat healthy watchdog samples as overdue until a fixed UTC cutoff covering one evaluation. Force a zero result after the cutoff even if samples disappear. Preview both states and check the original rules are unchanged. Do not ingest fake events, touch holds or disable the scheduler.
3. Apply the temporary query to the existing grouped monitor. Confirm only the drill group opens, then closes on its next evaluation. Compare run times with notification history and recipient confirmation. If an actual incident opens, prioritize it.
4. Remove only the temporary branch after recovery. Compare with the saved configuration, preserve concurrent edits and verify the next scheduled evaluation. Record notification dispatch and inbox receipt separately. This drill covers the alert path. Use staging for restore failures and actual command behavior.

## Reserve verification alerts

The two reserve rules in [service-failures.apl](service-failures.apl) are active in **Service failures** following PR #661. The three-monitor limit still applies. Both new rules cleared on baseline data and breached with query-only synthetic input.

- `battery-hold.reserve-command` counts application dispatches for start, restore and compensation. The initial threshold is ten across all homes in ten minutes. Compare with normal usage and investigate loops before tuning. Internal HTTP retries are not counted separately.
- `battery-hold.reserve-confirmed` records a matching Tesla reading. `battery-hold.reserve-retry` marks a transient mismatch, invalid reading or unavailable connection. Inspect operation, attempt and result under data. See [reserve verification](../battery-hold-monitor-operations.md#verify-the-reported-reserve).
- A single `battery-hold.reserve-unconfirmed` or `battery-hold.verification-failed` in 15 minutes alerts. Check the hold and owner intent first. An uncertain start or failed tracking write can leave no hold. Check command timing privately and escalate immediately. A cleared time window alone does not establish recovery.
- The existing independent watchdog includes verificationLate for reads overdue by at least ten minutes, even when the last active hold has ended. Check the cron gate, remaining runtime budget and backlog.
