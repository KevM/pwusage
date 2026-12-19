# Powerwall Usage 

Grid Squirrel (code name PWUsage).

This application helps you track your Powerwall usage and monitor your energy production and consumption. The main goal is for users who have time of use (TOU) rates and want to optimize their energy usage. 

For authentication alerts and independent uptime checks see the [observability runbook](../../docs/operations/observability.md#auth-abuse-and-production-health).

## Configuration

Create a `.env` file in the root directory (or use `env_file` in Docker) with the following variables:

### Required
- `DATABASE_URL`: Use local PostgreSQL for Development, marked Dev for Preview and the production project for Production. Keep the three scopes separate. See [database isolation](../../docs/dev-database-copy.md#application-connections).
    - **Important**: Use the **Transaction Pooler (IPv4)** connection string on port `6543` to avoid connection limits and ensure IPv4 compatibility in Docker.
    - Format: `postgres://[user]:[password]@aws-0-[region].pooler.supabase.com:6543/[dbname]?sslmode=require`
    - Make sure to explicitly provide the password (do not use the placeholder).
- `DATABASE_SSL_CA` (Optional): PEM of the CA that signs the database certificate. Remote databases are always verified (chain and hostname), by default against the Supabase Root 2021 CA bundled in `src/lib/db-ssl.ts`; set this only if Supabase rotates that CA or you use another host. `sslmode` and other `ssl*` URL parameters are ignored for remote databases; `localhost` and Unix-socket URLs keep their own settings.
- `DATABASE_SSL_CA_FILE` (Optional): Path to a CA PEM file, used when `DATABASE_SSL_CA` is unset.
- `NEXT_PUBLIC_APP_URL`: The base URL of your application. Used for API calls and OAuth redirects. Example: `http://localhost:3000`
- `DEV_TESLA_CLIENT_ID`, `DEV_TESLA_CLIENT_SECRET`: Dev credentials for `tesla:pwusage`.
- `DEV_TESLA_GRIDSQUIRREL_CLIENT_ID`, `DEV_TESLA_GRIDSQUIRREL_SECRET`: Dev credentials for `tesla:gridsquirrel`. Configure each app used for consent or refresh. See [production settings and cutover](../../Authentication.md#two-tesla-apps).
- `TESLA_CONSENT_APP` (Optional): The Tesla app new sign-ins consent through, `tesla:pwusage` (default when unset) or `tesla:gridsquirrel`. Existing connections keep refreshing through the app they were made with.
- `AUTH_SECRET`: Required for sign-in. Generate a unique local value with `openssl rand -hex 32` and store it in your ignored environment file. See [key isolation and rotation](../../Authentication.md#authentication-key-isolation).

### Optional / Integrations
- `DISCORD_ANNOUNCEMENTS_WEBHOOK_URL`: Discord webhook URL for sending system announcements.
- `RESEND_API_KEY`: Resend key for sending email. Use a sending-only, domain-restricted key; never a full-access key on Vercel. Unset means sends fail. See [Email](../../docs/operations/email.md).
- `EMAIL_ALLOWLIST`: Comma-separated addresses that non-production environments (beta preview, local) may email. Outside production every other address is suppressed. Set on Preview and locally; see [Email](../../docs/operations/email.md).
- `RESEND_WEBHOOK_SECRET`: Signing secret for the Resend delivery webhook (`/api/webhooks/resend`). Production only. Unset means the endpoint answers 503. See [Email](../../docs/operations/email.md).
- `ACCOUNTS_SIGN_IN`: set to `on` to enable emailed sign-in, `/account` and passkeys. Anything else (the default) answers 404 on those routes. Production stays off until launch. See [Authentication](../../Authentication.md) "Emailed sign-in and passkeys".
- `WEBAUTHN_RP_ID`: the host passkeys are bound to (beta: its own host, no scheme or port). Passkeys work only while `ACCOUNTS_SIGN_IN=on`, this is set and the request host equals it. Unset means no passkeys.
- `RESEND_FULL_ACCESS_KEY` and `RESEND_SEGMENT_ID`: script-only, for the daily contact sync (`scripts/sync-resend-contacts.ts`). Set them as GitHub secrets, never on Vercel. See [Email](../../docs/operations/email.md).
- `TOKEN_ENCRYPTION_KEYS` and `TOKEN_FINGERPRINT_KEY`: required to protect Tesla and TRMNL tokens at rest; see [Authentication](../../Authentication.md) for setup and rotation.
- `TRMNL_CLIENT_ID`: Client ID for Trmnl integration.
- `TRMNL_CLIENT_SECRET`: Client Secret for Trmnl integration.
- `JWT_EXPIRY_DAYS`: Session duration in days (default: `7`).
- `JWT_REFRESH_THRESHOLD_HOURS`: Refresh token if expiration is within this many hours (default: `24`).
- `CRON_SECRET`: Secret key used to authorize Vercel Cron Job requests.
- `DATA_RETENTION_DAYS`: Number of days of raw energy data kept before it becomes eligible for archival (default: `365`). It controls archive/trim eligibility, not automatic deletion.
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_HISTORY_BUCKET`: Cloudflare R2 credentials and bucket (`pwusage-history-prod` in prod, `pwusage-history-dev` in Dev/beta) for the history archive. Without all four the archive cron does nothing.
- `HISTORY_ARCHIVE_ENABLED`: set to `true` to let the daily archive cron run (unset in Dev and beta, where the copied job is a no-op).
- `HISTORY_ARCHIVE_KEY_PREFIX`: object key prefix inside the bucket (`dev/` in Dev/beta; empty in prod).
- `HISTORY_ARCHIVE_SITE_IDS`: optional comma-separated site ids to restrict archiving to (default: all sites).
- `HISTORY_ARCHIVE_YEAR_ROLLUP`: set to `true` to also roll completed years up into one object per site-year.
- `HISTORY_BACKFILL_ENABLED`: set to `true` to let the backfill cron walk site history back to install (prod only; it also needs the archive on, and refuses a dev-marked database).
- `HISTORY_BACKFILL_SITE_IDS`: optional comma-separated site ids to restrict the backfill to (default: all sites).
- `HISTORY_BACKFILL_MAX_DB_MB`: the backfill pauses while the database is larger than this (default: `220`).
- `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`: Apple Push Notification service token-auth key (10-character Key ID, Team ID, and the full `.p8` PEM; `\n` escapes accepted) for battery hold Live Activity updates. `APNS_BUNDLE_ID` is optional (default `fm.rodeo.pwusage`). Without them the delivery cron does nothing. Production APNs is used only when `VERCEL_ENV=production`; Preview deployments send sandbox pushes only. Setup steps: [Live Activity delivery](../../docs/battery-hold-live-activity-delivery.md).
- `APPLE_MAPS_TEAM_ID`, `APPLE_MAPS_KEY_ID`, `APPLE_MAPS_PRIVATE_KEY`: Apple Maps Server API key (10-character Team ID and Key ID, and the full `.p8` PEM; `\n` escapes accepted) for calendar trip geocoding and driving distances. Without them calendar sync records `maps_unavailable` and makes no Maps calls. See [`src/lib/ev-calendar/README.md`](src/lib/ev-calendar/README.md).

### Deployment & CI (GitHub Actions Secrets)
These variables are set as Secrets in your GitHub repository for automated deployments, backups, and migrations:
- `DATABASE_URL`: The production database connection string. Used for running production migrations and creating pre-migration backups.
- `DEV_DATABASE_URL`: Connection string for the preview/staging database (used for migration verification on PRs).
- `CRON_SECRET`: Secret key used to authorize sub-daily cron triggers. The migration job replaces the `{{CRON_SECRET}}` placeholder in SQL migration files with this secret at deploy time.
- `BLOB_READ_WRITE_TOKEN`: Vercel Blob token used for uploading daily/pre-migration database backups.
- `VERCEL_TOKEN`: Vercel Personal Access Token for CLI-based deployments.
- `VERCEL_ORG_ID`: Your Vercel Organization/Team ID.
- `VERCEL_PROJECT_ID`: Your Vercel Project ID.
- `DISCORD_WEBHOOK`: Discord Webhook URL for Build/Deploy status notifications.

## Bill summary Wasm preview experiment

On a Vercel preview, open a home's **Estimated Bill** to price its rate buckets
with the Swift code from `PWUsageCore`. Add `billPricing=typescript` to the URL
for the control. Both paths use the same energy reads and bill display. The
preview retains canonical TypeScript prices if Wasm fails or the results differ.

Use runtime events `bill-pricing.wasm.initialized` for module read, compile and
instantiation time, and `bill-pricing.preview` for the selected engine, first use
in the instance, and per-request pricing time. Compare `page.completed` for
end-to-end page time with the same home and billing dates. Wasm's first use in
a process and a Vercel function cold start are distinct measurements.

The change classifier prepares Wasm on the same Linux runner for code changes.
CI restores the shared Wasm binary before starting Swift.
The key covers the Swift source tree, bridge, build script, Swift version, and
workflow pins. A miss builds the shared `PWUsageCore` Wasm binary (`wasm/pwusage-core.wasm`,
bridging Bill Pricing, Solar Layout Detection, Solar Forecasting, Smart Shift,
Solar Health, Savings, and Payback) with Swift 6.4.3, optimizes it with
`wasm-opt -O1`, and transfers it to the web test, build, and preview jobs as a
short-lived workflow artifact. CI validates the module on both paths.
The multi-year solar analysis integration suite runs on its own runner. Two
Vitest shards split the remaining files, each with a private PostgreSQL cluster.
CI caches PostgreSQL 17 binaries by runner image and checks that they can
initialize a cluster before use. It never caches the test databases.
Run `npm run test:compact` locally to exercise all three together.

On the Estimated Bill tab, the preview starts
warming Wasm concurrently with the page's database reads. The preview upload
includes the generated binary. To run the Wasm integration tests locally,
install the Swift release pinned in `.swift-version` and its matching full Wasm
SDK (and optionally Binaryen for `wasm-opt`), then run
`bash scripts/build-pwusage-core-wasm.sh`. With
[swiftly](https://www.swift.org/install/), `swiftly install` in this directory
installs the pinned release and the script uses it automatically. Without
swiftly on macOS, the script falls back to a matching toolchain in
`~/Library/Developer/Toolchains`, because Xcode's own `swift` is a different
release that the Wasm SDK rejects. The SDK install command is in the
`scope` job of `.github/workflows/ci.yml`. When you bump the
release, update `.swift-version`, the CI container tag and the SDK URL together.

## Home creator

New Homes record the creating account in `Site.created_by_user_id` on insert. It supplies historical
evidence only and grants no permissions. Connection failover, refreshes and rejoining leave it alone.
A null value means the creator is unknown or the account was deleted. Never infer the creator from
`user_id`, `tesla_connection_user_id` or the oldest remaining membership.

## Site Settings

Site Settings opens an overview with links to Billing and Rate Plans, Solar
System, Display, People, Connections, and Battery Saver. Each link opens a
focused view of the same home. Connections contains the TRMNL device preview
and setup alongside AI apps and integration tokens.

The TRMNL energy chart shows today's solar forecast as a dotted line when a
usable forecast is cached. Forecast refreshes run after the markup response.

## Active days and full history

A site counts one active day for each site-local date on which a person opens it. The web
dashboard counts a signed-in render of `/site/[id]` (every tab; sign-in and access screens don't
count), and the iOS app calls `POST /api/site/[id]/activity` when it comes to the foreground with the
site selected. Widgets, Live Activities, `/power`, TRMNL, MCP and crons never count. A site with no
time zone is not counted. The first counted day also starts the solar layout scan when the site has
no scan row yet; an existing row is left alone. A failed count or scan start is logged as
`site.activity.failed` and never fails the page or the route. The route returns the full-history
access state (`{ version: 1, access }`). `GET /api/site/[id]/history/access` returns the same state without
counting anything: the dashboard's loading card polls it every 90 seconds while visible, shows the walk's
percent done (`progress`), and once the walk finishes shows a one-time notice (`completedAt`, 30-day window).
`POST /api/site/[id]/history/opt-in` opts an `available` site
into its full history (sets `history_opted_in_at` once, logs `site.history.opted-in`) and returns the
new state; any other state, or a retry, changes nothing. See
[`src/lib/full-history/README.md`](src/lib/full-history/README.md) and the
[design](../../docs/superpowers/specs/2026-12-12-full-history-opt-in-design.md).

The site dashboard shows a full-history card below the solar setup banner: the offer when `available`
(dismissible on this device, `pwusage:full-history-offer-dismissed:<siteId>`), one status line while
`loading`, and nothing when `locked` or `covered`. Where the stored history runs out, one quiet line says
what is missing or becomes the Load action: the History day picker at the oldest stored day, the Savings
and Payback panels when coverage starts after the install date, and the Full History site settings entry
(which also gives the reason). The words live in `src/lib/full-history/full-history-copy.ts`; the components
are in `src/components/site/full-history/`.

## Integration Tokens

Create an integration token under **Site Settings → Connections** to read the
current bill from a script or another app. Open **Connection FAQ** on that page
for request instructions. See [integration tokens](../../Authentication.md#integration-tokens)
for the endpoint, ETags, and data freshness.

## Remote MCP Server (OAuth 2.1)

Connect AI assistants to `POST /api/mcp` using OAuth 2.1 + PKCE (`S256`).
Discovery metadata is served at `/.well-known/oauth-protected-resource` and
`/.well-known/oauth-authorization-server`, with DCR (`POST /api/oauth/register`),
CIMD, consent (`/oauth/authorize`), token exchange/rotation (`POST /api/oauth/token`),
revocation (`POST /api/oauth/revoke`), and Site Settings management under
**Connections** (`/api/oauth/grants`), which also lists integration tokens. See
[Remote MCP Server & OAuth 2.1](../../Authentication.md#remote-mcp-server--oauth-21).
Users find the server address and per-app setup steps on the public `/mcp` page
(linked from the footer and the Connections card).

## Emergency controls

The [operator guide](../../docs/operations/incident-response.md#emergency-controls) covers the admin dashboard, database fallback, audit history and independent pauses for registration, Tesla rate plan writes, AI apps, billing integrations, TRMNL and EV calendars.

Operators can [pause new Battery Saver starts](../../docs/battery-hold-monitor-operations.md#pause-new-battery-saver-starts) across web and iOS without a redeploy. Existing holds can still restore. The external health probe checks for [overdue restorations](../../docs/operations/observability.md#battery-saver-restoration-watchdog) independently of the restore job.

## Cron Jobs

Every schedule is a Supabase `pg_cron` + `pg_net` job created by a migration (search `db-migrations/` for `cron.schedule`) and authorized with `CRON_SECRET`. Most call the app only when their work queue has something due; pg_cron "succeeded" therefore means the gate ran, not that a request was sent: in `cron.job_run_details`, `return_message` is `1 row` when a request went out and `0 rows` when the gate held it. Outcomes are in Axiom (`route startswith '/api/cron/'`) and, for 6 hours, in `net._http_response`.

- **User Status Check** (`/api/cron/check-users`): daily at 08:21 UTC, every run. Verifies Tesla Fleet API credentials for all users to ensure tokens are valid and active. Updates `last_checked_at` and `auth_status`. Accounts that are inactive or must reconnect Tesla are counted (`inactive`, `awaitingReconnect`) but not checked, since only a new login changes them. A no-op on the dev-marked copy.
- Energy history is compact day records written straight from Tesla (`CompactHistoryStore.writeDay`); there is no raw table or retention cron.
- **Battery Saver** (`/api/cron/restore-reserve`): every 5 minutes, called when a hold is active, a Live Activity needs work or a [reserve verification](../../docs/battery-hold-monitor-operations.md#verify-the-reported-reserve) is due. Checks each hold, then sends Live Activity updates (a no-op until the `APNS_*` variables are set). See [Live Activity delivery](../../docs/battery-hold-live-activity-delivery.md).
- **Gap heal** (`/api/cron/heal-gaps`): every 2 hours at :37. Re-fetches missing history days for sites used in the last 7 days.
- **History archive** (`/api/cron/archive-history`): hourly at :43, called only when `archive_history_due()` says so: a settled month still holds inline payloads, a re-login made given-up days refetchable, a tombstone is due, or `ArchiveHistorySchedule.next_run_at` has passed (the route sets it to the next slot after a pass with work, otherwise 23 hours later, so it still runs about once a day). Sweeps unreferenced R2 objects, refetches re-authorized days, heals then moves settled months of day records from Postgres into R2 (and rolls years up when enabled), then writes settled-year day files for client downloads; stops starting work at 40 s. A no-op unless `HISTORY_ARCHIVE_ENABLED=true` and the R2 variables are set. To run it by hand with exported env vars: `npx tsx scripts/archive-history.ts --site <id> [--rollup]` (ignores the enabled flag, 10-minute budget, prints the summary JSON).
- **History backfill** (`/api/cron/backfill-history`): every 10 minutes at :04, called only while a site with a usable Tesla connection is due. Walks each site's day records back to its first real data in budgeted slices (`SiteHistoryBackfill` keeps the cursor), records that first day in `Site.history_backfill_from`, and leaves moving them to R2 to the history archive. A no-op unless `HISTORY_BACKFILL_ENABLED=true` and the archive is enabled; it pauses while the database is over `HISTORY_BACKFILL_MAX_DB_MB` or 1,500 settled days wait to be archived. Design: [history back to install](../../docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md).
- **Tariff re-attribution** (`/api/cron/reattribute-tariffs`): every 5 minutes, called only while a re-attribution is pending or stalled.
- **Utility rate estimates** (`/api/cron/urdb-estimates`): every 10 minutes, called only while a site needs an estimate; at most five sites a run.
- **Run-history prune**: nightly at 03:41 UTC, deletes `cron.job_run_details` rows older than 7 days (SQL only, no route).

## Weekly egress check

`scripts/check-pg-stat-statements.ts` prints the top `pg_stat_statements` statements by
rows/total time from the dev database and is scheduled weekly (Sunday 07:00 UTC) by
`.github/workflows/egress-check.yml`. It is read-only and dev-only: it refuses production,
requires `DEV_DATABASE_URL`, and verifies the positive dev marker
(`pwusage_env.environment = 'dev'`) before reading anything. Run it by hand with:

```bash
DEV_DATABASE_URL=... npx tsx scripts/check-pg-stat-statements.ts [--top <n>] [--order rows|total_time|calls]
```

The weekly job also posts the report to the **#egress** Discord channel via the
`DISCORD_EGRESS_WEBHOOK_URL` repo secret (embed: OK/FAILED title, report as description,
truncated to Discord's embed limit). If the secret is unset the post is skipped with a
warning and the report only appears in the workflow log. The job fails (and GitHub emails
the failure) when the check exits non-zero, but the Discord post still runs.

The signal covers the dev copy; there is no production pg_stat_statements guarantee. A
Supabase egress alert at ~50% of tier is the remaining (infra) half of the signal.

## Getting Started

First, run the development server:

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) with your browser to see the result.

### Testing on a device

[`dev.sh`](../../dev.sh), at the top of the repo, serves a PR from your own Mac and database,
so pushes to beta and the Dev database cannot disturb it:

```bash
./dev.sh 574             # the web app, from the folder that has PR #574's branch
./dev.sh                 # this checkout
./dev.sh 574 --install   # also build the iOS app, install it on your iPhone and open it
./dev.sh 574 --xcode     # also open it in Xcode, for its debugger and console logs
./dev.sh 574 --restore   # a migration was edited after it ran: go back to before it
```

Coding agents run this for you: `/phone` in Claude Code or `$phone` in Codex
([`.agents/skills/phone`](../../.agents/skills/phone/SKILL.md)) runs `./dev.sh --install` for the checkout they work in.

It uses the folder that has the PR's branch checked out, uncommitted work included. It starts
Docker and the database, applies the folder's new migrations (after a snapshot), installs
dependencies and builds the shared core when needed, and serves the web app. Branches need this
support merged in.

`--install` and `--xcode` point the iOS app at your Mac and use your iPhone: the one paired with
it, or, if there are several, the one named by `SANDBOX_DEVICE` (name or UDID) in the settings
file.

- `--install` needs no Xcode window. It makes a Debug build, never Release (which talks to
  production), and replaces the PWUsage already on the phone. If the phone cannot be found,
  built for or installed on, the web app is still served and the reason is printed.
- `--xcode` sets Xcode to run on your phone (press Run). The first time, macOS asks whether your
  terminal may control Xcode; allow it.

Scheduled jobs go nowhere in the sandbox. **A battery hold started there changes the real
Powerwall and is not restored automatically.**

#### One-time setup

1. Install Docker Desktop, the Supabase CLI, Tailscale (on the device too) and XcodeGen.
2. Create the database project: `supabase init` in `~/.pwusage-sandbox`, with `project_id`
   `pwusage-sandbox`. The migrations need Supabase's extensions, not a plain Postgres.
3. Tesla will not register a `ts.net` callback, so sign-in goes through a forwarder: a
   separate Vercel project on a registered domain whose only job is to redirect
   `/auth/tesla-callback`, query included, to your `ts.net` address.
4. Put the settings in `~/.pwusage-sandbox/env`. They override a folder's own `.env` files:

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
DEV_PUBLIC_ORIGIN=https://<machine>.<tailnet>.ts.net   # the address the device opens
NEXT_PUBLIC_APP_URL=https://<forwarder domain>          # what Tesla redirects to
DEV_TESLA_CLIENT_ID=
DEV_TESLA_CLIENT_SECRET=
TOKEN_ENCRYPTION_KEYS=local:<openssl rand -base64 32>
TOKEN_FINGERPRINT_KEY=<openssl rand -base64 32>
DEV_DATABASE_URL=                                       # only for copying data
```

`DEV_PUBLIC_ORIGIN` is ignored in production. Without it, live reload and
cookie-authenticated writes are refused on that address.

#### Your data

After signing in once, copy your own sites from Dev, from `cmd/next-app`:

```bash
npm run sandbox:seed               # first copy
npm run sandbox:seed -- --replace  # again, discarding sandbox changes to those sites
```

It never touches the sandbox's sign-in, copies no one else's sites, and reads archived
history with the signed-in `wrangler` CLI.


Solar Health and Savings replay tests use the same JSON fixtures as the native
PWUsageCore tests. The Savings bridge uses the mobile history route's five-minute
slot rounding and the effective-dated tariff timeline. The Solar Health bridge
accepts the shared layout, history samples and historical precipitation flags.
See [Oakridge parity evidence](../../task.md#oakridge-matched-input-replay) for
the initial Dev comparison.


## Live header and the web SiteStore

Every `/site/[id]` view shares one client `SiteStore` per home
(`src/lib/site-store/`). The `/site/[id]` layout reads the home's settings and
current tariffs (Vercel Data Cache), yesterday's and today's day records, today's
refresh etag, the completed-days cycle balances and the stored live reading, after
`verifySiteAccess`, without calling Tesla. That read streams in behind the page and
hydrates the store (memoized with React `cache()` so `/site/[id]/live` shares the
same server read), so switching tabs or opening Live reuses it.

While the header strip or `/site/[id]/live` is visible, the store polls
`GET /api/site/[id]/power?cached=1` every minute and refreshes today every 5 minutes
(and immediately on site-local midnight rollover, without `force: true`) through
`POST /api/site/[id]/days/today/refresh` with `knownEtag`, so an unchanged check
reads no payload. It pauses while the tab is hidden. The 24-hour sparklines, the
active rate period, the active-period headroom glyph, and `/site/[id]/live`'s today
totals, chart rows, by-period table, stale-reading fallback, and Sankey diagrams
are derived in the browser from those records, the tariffs and `sankeyRenderer`.
`LiveDetailClient` seeds `billSummary` from `readCurrentBilling` on SSR and
revalidates `GET /api/site/[id]/bill-summary` when `todayEtag` moves, the active
period changes, the day or billing cycle rolls over, or tab visibility is regained;
Smart Shift and Estimated Bill remain server-evaluated because `pwusage-core.wasm`
runs on `node:wasi` and month-so-far billing stays server-authoritative. The headroom
is unknown after the home's day rolls over until the next server render. DataSyncer's
today check goes through the same store and request. The Products cards poll
the same cached `/power` reading and derive the rate period from each home's
tariffs.

The legacy `GET /api/site/[id]/live` route is gone: iOS, the widgets and the web all read
`/power`, `/days/today/refresh`, `/tariffs` and `/bill-summary` instead.

## Day records (`/api/site/[id]/days`)

`GET` serves a site's stored 5-minute day records (`from`/`to`, or a `changedSince` sync) and never
calls Tesla; `POST` fills missing days from Tesla. Calendar reads (no `changedSince`) carry a strong
`ETag` built from row metadata only (each day's revision, payload checksum, status, fetch time and
`final`, plus the site, time zone, range and `nextFrom`), so a matching `If-None-Match` answers `304`
without reading a payload from Postgres or R2. A range whose days are all `final`, with none missing
and none today, is `private, max-age=86400`; any other range is `private, no-cache` (revalidate every
use). Both send `Vary: Cookie`. `changedSince` syncs, fills and errors stay `private, no-store`. A
response whose payload read disagrees with its version read (a day rewritten in between) is sent
`no-store` without an ETag. `request.completed` logs a 304 with `notModified: true`.

Fills reach at most `FULL_HISTORY_FREE_FILL_DAYS` (365) days back for every member with site access.
A fill whose Tesla import would start earlier than that answers `403 FULL_HISTORY_NOT_ENABLED` until
the site opts in (`isFullHistoryEnabled`: `Site.history_opted_in_at` set, or a `SiteHistoryBackfill`
row exists). The refusal is checked before any Tesla client or import lock. The web sync
(`data-sync-client.ts`) treats it as a quiet skip: no error status and no retry. The refused slice's
days inside the free year are sent on their own, the run goes on to its other slices, and once the gate
is known it no longer sends slices wholly before the free year. Slices wholly before the history start never reach Tesla and are never refused.

Why a day: a final day is rewritten only by an admin re-import or the archive cron's re-auth refetch
of a given-up day. Tariff re-attribution and the R2 roll-up keep the samples and fetch time, so the
JSON is unchanged (re-attribution still mints a new revision, which only costs one full response).
The web History page prefetches the neighbouring dates once a date loads and revalidates
(`cache: 'no-cache'`) whenever its own sync changes days. iOS keeps its authenticated session's URL
cache off and syncs with `changedSince`, so it doesn't use these headers.

## Solar analysis snapshots

`GET /api/site/[id]/solar-analysis` authorizes the site member and returns the
last stored Solar Health, Savings and Payback result, or a null snapshot while
the first refresh is pending. The response carries the original computation
time, history span, weather coverage, and missing prerequisites. A read renews
site demand at most once an hour. Interactive requests never load archive
payloads or call Open-Meteo.

The `solar-analysis-trigger` database schedule calls the authenticated cron
every ten minutes when a requested site is due. Each invocation claims one
site with a bounded lease. The worker checks the archive revisions and status,
site-local day, site billing settings, rate plans, repricing status, battery
metadata, System Costs, and location and layout. Model changes bump
`MODEL_VERSION`. The worker compares the inputs again before publishing and
rejects a write from an expired or replaced lease. An unchanged revision
preserves the original result and computation time.

A refresh reads days a site-local year at a time, and only for years with work to do: a settled
year with a matching year day file comes from R2 in one GET, other years from Postgres and R2 (no
data cache). Solar Health caches each year (`health_years`) and Savings each billing cycle
(`savings_cycles`, read only when the revision changed), keyed by per-month row digests, the pricing
inputs and, for Savings, the simulated battery state entering the cycle. The worker schedules work
against a 25 s budget (`SOLAR_ANALYSIS_WORK_BUDGET_MS`). It saves unfinished work without publishing a
partial result. The site becomes eligible again after 10 s and resumes on a later cron tick. See
[the design](../../docs/superpowers/specs/2026-12-01-solar-analysis-checkpoints-design.md).
Historical precipitation covers
the model's dates through seven days ago and extends by one missing range per
refresh. Weather failures retain the matching cached range and retry after
15 minutes. This worker makes no operational forecast requests.

On the web, Solar System shows Panel Health, lifetime Savings, Payback, and
System Costs. The current Bill shows the billing cycle scenario comparison.
Both views read the stored snapshot and show its computation time. The System
Costs editor loads the existing site costs on demand and saves through the
site System Costs API.
