# TODO

Cross-session work that didn't fit the current focus. Pull from this list when picking up new work.

## How to use this list

When starting fresh work in this repo, check this file. If a session begins something here, leave a short note (date + branch/PR) under the item so the next session knows it's in flight. Once landed, delete the item.

## Production readiness

2026-12-18 · `docs/production-readiness` · Track launch work in the [production readiness plan](docs/plans/production-readiness.md). Keep the detailed cutover steps below.

## Accounts: emailed sign-in and passkeys, manual steps (2026-12-15, branch `feat-accounts`)

Code is in place (`Authentication.md` "Emailed sign-in and passkeys"); after merge:

- [ ] After the old production deployment stops serving requests, check `SELECT count(*) FROM "User" WHERE email IS NOT NULL AND email_verified_at IS NULL`. Both email migrations run before deployment. If the count is nonzero, inspect the rows and rerun [the idempotent cleanup](cmd/next-app/db-migrations/20261214214706_user_tesla_email_rerun.sql) before enabling email sign-in.
Keep production sign-in off until the [piece 6 launch checks](#domain-move-piece-4b-2026-12-15).
- [ ] **Reconnect Tesla wording.** The gate landed (#631): with `ACCOUNTS_SIGN_IN` on, the home page offers email only and Tesla is **Connect Tesla** for an account with none. The `tesla-reconnect` screen in `SignInRequired` still says "Sign in with Tesla" in its button and body; it should read **Reconnect Tesla** (spec non-goal "no Sign in with Tesla").

## Tesla disconnection and retention (2026-12-16)

- [ ] Implement [Home sharing, conditional Tesla membership and disconnected browsing](docs/superpowers/specs/2026-12-16-disconnected-tesla-design.md) using the [implementation plan](docs/superpowers/plans/2026-12-16-disconnected-tesla.md). Six-month expiry is proposed for inactive, disconnected homes’ readings only. Keep deletion off pending policy review.

## Second Tesla app (Grid Squirrel) setup and old app retirement (2026-12-14)

Code is in place (`Authentication.md` "Two Tesla apps"); these manual steps remain:

- [ ] 2026-12-18 · `fix/auth-secret-isolation` · [Split Dev and production Tesla credentials](Authentication.md#two-tesla-apps). Before deploying Preview, provision a separate Dev registration and set the Dev Grid Squirrel pair. Restrict production credentials to Production, remove local copies, reconnect affected accounts and retire the exposed registration.
- [x] `TESLA_GRIDSQUIRREL_CLIENT_ID` / `TESLA_GRIDSQUIRREL_SECRET` are on Vercel. Beta (Preview) runs `TESLA_CONSENT_APP=tesla:gridsquirrel` since 2026-12-15, after registration (before it, every Fleet API call returned 412 "must be registered in the current region").
- [x] Partner registration for `tesla:gridsquirrel` on `gridsquirrel.app`, `na` and `eu`: done 2026-12-15 (register 200; the lookup still answers 403). To serve the key, `gridsquirrel.app` is a proxied CNAME to Vercel and the Cloudflare redirect rule skips `/.well-known/appspecific/` and `/.well-known/acme-challenge/`; every other path still 302s to `pwusage.fm.rodeo`.
- [ ] At launch, flip production `TESLA_CONSENT_APP=tesla:gridsquirrel` with the domain move below. The production login origin follows it (`DesignDecisions.md`). Until then production stays on `tesla:pwusage`.
- [ ] Retire the old app once no `connection_client = 'tesla:pwusage'` users remain (or the rest are told to reconnect); remove its env vars and key afterwards.

## Domain move (piece 4b, 2026-12-15)

Spec: [docs/superpowers/specs/2026-12-15-accounts-move-design.md](docs/superpowers/specs/2026-12-15-accounts-move-design.md).
Behaviour: `Authentication.md` "Domain move and carry-over".

Beta setup (before testing the branch):

- [x] Cloudflare: `beta.gridsquirrel.app` CNAME to `cname.vercel-dns.com`, DNS only (not proxied).
- [x] Vercel: add `beta.gridsquirrel.app` to the project, leaving the Preview env unchanged (move off), and alias it to the beta deployment, so the host serves a real site.
- [x] Tesla developer portal: add `https://beta.gridsquirrel.app/auth/tesla-callback` as a redirect URI on both Tesla apps (beta consents through the PWUsage app until the Grid Squirrel app is registered). Tesla needs the host to be live first, and the env must not flip before this, or beta Tesla sign-in breaks.
- [x] Turn the move on: Preview env `NEXT_PUBLIC_APP_URL=https://beta.gridsquirrel.app`, `LEGACY_APP_URL=https://pwusagebeta.fm.rodeo`, `WEBAUTHN_RP_ID=beta.gridsquirrel.app`, then re-run CI (it aliases both beta hosts; a dashboard redeploy alone moves neither alias).
- [x] On beta also check (2026-12-15: sign-out found a sid fork on Tesla reconnect, fixed in #634 and rechecked; Tesla sign-in during the flip skipped, covered by tests): sign out on the new host, then visit the old host and it stays signed out; start a Tesla sign-in just before the env flip completes and it still finishes; restore two old-host tabs together and both land signed in.
- [x] Try it end to end on beta (done 2026-12-15: carry-over from the old host, Tesla connect on the new host, passkeys on the new host, a new AI app connection, iOS sign-in through the old host's `/login` forwarding; skipped: an AI app connected before the move refreshing, none on beta, covered by tests): carry-over from the old host, passkeys on the new host, Tesla connect, TRMNL "Confirm your email" screen, iOS sign-in through `/login` forwarding, a connected AI app refreshing its token.

Production launch (piece 6):

- [ ] Remove the old `/profile` page, point `GlobalHeader` directly at `/account` and make the `/profile` redirect permanent.
- [ ] Set `LEGACY_APP_URL=https://pwusage.fm.rodeo` and flip `NEXT_PUBLIC_APP_URL=https://gridsquirrel.app`, `WEBAUTHN_RP_ID=gridsquirrel.app` and `TESLA_CONSENT_APP=tesla:gridsquirrel` together (partner registration done first; see above).
- [ ] Alias the production deployment to both hosts.
- [ ] **Enable email sign-in and passkeys.** After the email cleanup check above, deploy with `ACCOUNTS_SIGN_IN=on` and confirm passkeys are available on `gridsquirrel.app`.
- [ ] **Verify production sign-in end to end.** Request and receive a sign-in email, verify the code and open the dashboard. Register a passkey, sign out, then sign back in with it. Confirm both flows appear in Axiom’s Security & Authentication dashboard.
- [ ] **Monitor sign-in with UptimeRobot.** Add a five-minute keyword check for the sign-in heading at `https://gridsquirrel.app/sign-in`. Enable email and Discord outage and recovery alerts and confirm the first check is UP.
- [ ] **After one week of production traffic**, review sign-in failures, rate limits, email delivery and latency against the [alert thresholds](docs/operations/observability.md#auth-abuse-and-production-health). Tune the existing three Axiom monitors to reduce false alarms and catch missed incidents.
- [ ] Consider hardening the session cookies with the `__Host-` prefix (needs `Secure` and `Path=/`, no `Domain`); the carry-over nonce cookie uses `path=/carry-over`, so it cannot take the prefix as is.
- [ ] After launch, compare `accounts.carryover.issued` with `redeemed` by hand (the `nonce_mismatch` monitor exists since 2026-12-16); see `docs/operations/observability.md`.
- [ ] Follow-up: remove the legacy MCP resource (`acceptedMcpResources` and the old-host discovery) once connected AI apps have moved to the new address.

## Grid Squirrel rename, step 2 (2026-12-13)

Spec: [docs/superpowers/specs/2026-12-13-grid-squirrel-rename-design.md](docs/superpowers/specs/2026-12-13-grid-squirrel-rename-design.md).
Do before the public App Store launch.

- [ ] **Own accounts and the domain move:** set up our own accounts and move the app to `gridsquirrel.app`.
  In flight (2026-12-14): design `docs/superpowers/specs/2026-12-14-accounts-email-passkeys-design.md`; piece 1 (two Tesla apps) is PR #622, branch `accounts-email-passkeys`.
  Piece 4a (accounts gate) is merged (#631); piece 4b (domain move on beta, old-domain carry-over, TRMNL pause) is on branch `accounts-move`; see "Domain move" below.
- [ ] **iOS accounts launch (piece 6):** flip the Release `PWUSAGE_API_ORIGIN` to `https://gridsquirrel.app` and add that host
  to `AppConfiguration.releasedAPIOriginHosts`; set the minimum app version (the 426 update-required response) at launch. The `gridsquirrel.app`
  Cloudflare pass-through for `/.well-known/apple-app-site-association` and the App ID's Associated Domains capability are
  done separately with the launch checklist.
- [ ] **App-to-web session handoff:** Settings → Account opens `/account` in Safari and the user signs in again there. Add a
  handoff only if that proves annoying. Universal links are not planned.
- [ ] **Before adding Enphase/FranklinWH:** provider connection table so several accounts can share one provider login; memberships through it (`DesignDecisions.md` "One account per Tesla login").
- [ ] **Email (Resend): after launch, move the delivery webhook** from `https://pwusage.fm.rodeo/api/webhooks/resend` to
  `https://gridsquirrel.app/api/webhooks/resend` (the old host keeps serving `/api`, so nothing breaks before then). The
  contact sync is set up (2026-12-16) and runs daily; its first run found no confirmed production addresses (switch off).
- [ ] **Remove the transition copy:** delete web `TRANSITION_COPY` and iOS `Brand.Transition` once the domain move lands.
- [ ] **Reverse the Cloudflare redirect:** the 302 from `gridsquirrel.app` / `getgridsquirrel.com` to `pwusage.fm.rodeo`
  flips so the old address redirects to the new one. The `gridsquirrel.app` rule (dynamic redirect phase) already passes
  `/.well-known/appspecific/` and `/.well-known/acme-challenge/` through to Vercel; at launch, delete the rule.

## EV planner forecast lookup (2026-12-12, week-ahead solar)

EV planner forecast lookup misses :30 slots (`charge-planner.ts:211`). It looks up forecast power by
exact half-hour start, but intervals are hourly, so every :30 slot misses and falls back to the usual
pattern. Fix on its own; not part of the week-ahead solar work.

## Week-ahead solar follow-ups (2026-12-12)

- [ ] Profile the per-call `calendarDays` cost in the Smart Shift forecast weighting with PWUsageDevOptimized.
- [ ] Add a spring-forward test for the forecast-weight edges.
- [ ] Add a seam and a test for the usual-daily-use stale-generation guard.
- [ ] Show usual use in the future-day chart scrub.
- [ ] Consider using over and under days in the week summary.

## Site images refresh (2026-12-11, branch `about-page-refresh`)

Spec: [docs/superpowers/specs/2026-12-11-about-page-refresh-design.md](docs/superpowers/specs/2026-12-11-about-page-refresh-design.md);
plan Task 4 covers the login hero.

- [ ] **Login hero, day and evening:** replace `login-summary-v2.png` / `login-summary-dark-v2.png` on `/` with a
  wide midday scene (light mode) and a matching evening scene (dark mode), in the About page frames' style, with the
  product sentence in HTML. `hero-midday.png` exists in the image scratch; the evening one is being generated with an OpenAI
  image model (exact prompt and crop recorded with it). `login-summary-v2.png` also feeds the home link preview
  (`src/lib/og-hero-images.tsx`); move that to the new hero before deleting it.
- [ ] **Product tour page:** a separate page that walks through the app. `src/app/about/sample-bill-model.ts` (real-shaped
  sample bill) can drive `BillEstimateHeaderCard` + `BillOutlookLanesCard` there; first step its points by local
  calendar day (it steps fixed 24 h, so daylight-saving months shift dates by an hour and repeat the last point).

## Multi-provider data sources — parked (2026-12-11)

Notes and outline plan: [docs/plans/2026-12-11-multi-provider-data-sources.md](docs/plans/2026-12-11-multi-provider-data-sources.md).

- [ ] **Waiting on Enphase:** reply to the 2026-12-11 email about free API access for open-source apps.
- [ ] **Resume when** a second provider offers free access at useful volume; don't re-architect before then.

## Calendar EV charging forecast (2026-12-07, PR #571 + Phase 2–4 follow-ups)

Spec: [docs/superpowers/specs/2026-12-07-calendar-ev-charging-forecast-design.md](docs/superpowers/specs/2026-12-07-calendar-ev-charging-forecast-design.md).
Phases 1–4 (server ingestion/pruning, Next-2-Charges planner, Smart Shift + Bill Outlook + MapKit UI, and iOS proactive nudges) are implemented across `cmd/next-app/src/lib/ev-calendar/` and `cmd/ios-app/`.

- [ ] **Apple Maps key:** set in Vercel (Preview and Production) on 2026-12-07; still to add the three
  `APPLE_MAPS_*` names to `example.env` (agents are blocked from editing it).
- [ ] **Apple Maps terms (Attachment 6) legal review:** confirm the DPLA Attachment 6 retention and
  side-by-side MapKit display reading with Apple or counsel.
- [ ] **Re-included trip with no pin (server change):** a trip excluded and then re-included may have no map pin until
  its stops are fetched again, because the server caches stops for 60 minutes and the cached answer left the trip out
  while it was excluded (as does an app request already under way when the trip is excluded). The app can't tell; the
  stops route needs to answer for the planned trips (or let a forced fetch bypass its cache).
- [ ] **Trip miles vs the drawn route:** a trip's miles and kWh come from the server's estimate at sync time, and the
  route on the full-screen map is asked of Apple Maps on the phone (`EvTripRoutes`), so the two can differ. Look at
  how far apart they get, and whether the plan should use the route people see.
- [ ] **Phase 5 (future):** direct telemetry webhooks (WiCAN Pro / Tesla Vehicle OAuth writing `measured`
  `VehicleSocSnapshot` rows) and optional on-device EventKit ingestion for iOS calendars.
- [ ] **Web calendar link check (2026-12-12, after `feat/ev-calendar-settings-crud`):** iOS checks a
  pasted link on the phone; browsers can't fetch iCloud/Google feeds across origins, so the web needs a
  server check endpoint (fetch with `fetchIcs`, confirm `BEGIN:VCALENDAR`, store nothing) used by
  `EvCalendarSettings.tsx`, plus the same per-provider "where do I find this link" steps. Spec:
  [2026-12-12-ev-calendar-settings-crud-design.md](docs/superpowers/specs/2026-12-12-ev-calendar-settings-crud-design.md).
- [ ] **Smart Shift calendar setup cue (iOS, 2026-12-12):** a dismissible tab bottom accessory on Smart
  Shift (`AppTabView.swift` `tabViewBottomAccessory`) when the site has no calendar linked and no other
  accessory is showing, opening EV Calendar settings. Dismissal persists.
- [ ] **Share a calendar link into the app (iOS, 2026-12-13):** a share extension that accepts web links,
  so iPhone Calendar's Public Calendar › Share Link (`webcal://`) can go straight to Add Calendar. Turn
  away shared `.ics` files (a one-time copy, not a subscription). A share extension can't open the
  app, so it either adds the calendar itself (shared sign-in, link check, label) or hands the link to
  the app to finish. Helps iCloud mostly; Google and Outlook links come from their websites.
- [ ] **Use the iPhone's calendars (iOS, 2026-12-13):** a second way to add a calendar, through EventKit
  full access ("Use This iPhone's Calendars" next to "Add Link"). It reads every calendar on the phone
  (iCloud, Google, Exchange) with no public link. Needs its own design: the phone uploads only what
  the planner needs (the next week's events with a location: times, place, title for `#tag`) to a new
  endpoint; freshness depends on the app running or background refresh (`EKEventStoreChanged`); the
  usage string must say exactly what leaves the phone.

## Settled-year day files follow-ups (2026-11-30, branch `feat/ios-bulk-history`)

Spec: [docs/superpowers/specs/2026-11-30-day-year-files-design.md](docs/superpowers/specs/2026-11-30-day-year-files-design.md).

- [ ] **Watch the first fill-in on Prod:** check `yearFilesBuilt` on the `archive-history` cron summary until
  candidates drain. On 2026-12-04 two recent runs built 2 and 4 files with no failures; both stopped on the
  overall budget while also archiving months. Check that the archive queue keeps up with backfill.
- [ ] **On-device check:** on Oakridge, opt in to Full History from the Solar System row. The server walk
  should reach install; confirm the payback and Solar Health views fill in as the history loads.
- [ ] **Wire the year-file loader (`SiteDayYearFileLoader`) to the opt-in:** the phone-driven walk is gone, so
  nothing calls it. On-device Savings (`SavingsModel`, flows from `.distantPast`) and Solar Health
  (`SolarHealthPass`, `allSamples`) still read the phone's own store, so after an opt-in it only holds the
  synced year. Call `SiteDayYearFileLoader.load` when the site's `HistoryAccess` turns `loading`/`covered`
  (and on later launches while `covered`), or move those two views to the server snapshot and delete the
  loader, `PWUsageAPI+DayYearFiles`, `SolarHistoryStore+YearFiles` and their tests.
- [ ] **Bootstrap sync:** the first 365-day sync still pages `/days`. Use the previous year's file there
  only if first-launch timing shows it is worth it.

## History back to install follow-ups (2026-12-01, branch `feat/history-to-install`)

Spec: [docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md](docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md).

- [ ] **Monitor the Prod backfill:** on 2026-12-04 it was running for multiple sites, typically filling 22–26 days
  per active run; one site finished. One recent run reported two site failures, followed by successful fills;
  investigate if failures recur and check that the hourly archive drains the months. Never enable it on Dev/beta.
- [ ] **Watch the quota:** expect ≈ 74 MB more per database (Prod and the full-history Dev copy both; ≈ 1.5 KB
  per archived day since `perf/day-row-footprint`). If
  `stopped: 'db-size'` shows up or the shared 500 MB gets tight, lower `HISTORY_BACKFILL_MAX_DB_MB` or trim
  the Dev copy to recent years.
- [ ] **Measure per-day fetch time:** recent active runs filled 22–26 days in about 34 s overall. Continue comparing
  `daysFilled` and `durationMs`, including failures and idle runs, before retuning `SITE_MAX_TESLA_DAYS` or the schedule.
- [ ] **Solar analysis budget with full history:** Savings is now cached per billing cycle and the refresh is
  time-budgeted (`perf/solar-analysis-years`). As sites finish the backfill, check `solar-analysis.refresh`
  and `.checkpoint`: `durationMs` should stay under ~30 s, `savingsCyclesComputed` should be 1–2 on a normal
  day, and `yearFileLoads`/`yearReaderLoads` (server-side counters) should show settled years coming from year files. While a
  backfill is still moving the first day back, expect Savings to re-price from there each time.

## Day row footprint follow-ups (2026-12-01, branch `perf/day-row-footprint`)

Spec: [docs/superpowers/specs/2026-12-01-day-row-footprint-design.md](docs/superpowers/specs/2026-12-01-day-row-footprint-design.md).

- [ ] **Verify compaction on Prod:** two recent `archive-history` runs on 2026-12-04 reported `rowsCompacted: 0`.
  Check read-only that no archived row has `latest_metadata` and only `v1-conversion:` timelines remain inline.
- [ ] **Verify the checksum contract on Prod and Dev:** the binary-write compatibility release (#531) and
  legacy column-drop migration (#532) merged on 2026-12-02. Confirm the migration deployed, the table was
  rewritten, and the four legacy hex columns are absent; check Dev after its full copy as well. The old
  conversion query referenced the dropped columns and is no longer appropriate after the migration.
- [ ] **Summaries are now the bulk** (≈ 0.8 KB a day of ≈ 1.5 KB). Look at their unique key (≈ 265 B a day)
  before anything else if the quota gets tight.

## iOS: server-synced Smart Shift Jobs follow-ups (2026-11-28)

Spec: [docs/superpowers/specs/2026-11-28-ios-jobs-server-sync-design.md](docs/superpowers/specs/2026-11-28-ios-jobs-server-sync-design.md).

- [ ] **Drop the home's stored selection:** browsers remember their own job (2026-12-10; the iOS app follows in its own PR). Remove `is_selected`, `is_last_ev` and the `selectedId` request once no TestFlight build sends `selectedId` or requires `isSelected`/`isLastEv` when decoding jobs.
- [ ] **Offline write queue:** edits made with no connection roll back with an alert rather than queueing. Add an offline write queue only if people ask for it.

## Server bill cutover (2026-11-29)

Oakridge's **Bill so far** matched the web on the pre-cutover iOS build. **Energy through
10:35 a.m.** survived a force-quit and offline relaunch. The 30-day Axiom window had no
preview-pricing comparisons or mobile shadow mismatch reports. The cutover uses the existing
TypeScript bill endpoint. The Oakridge Dev route and web pricing path both returned
$39.47 with identical rate-period totals. A warm bill revalidation returned 304 with
1,454 bytes of PostgreSQL protocol traffic. A cold full response used 23,847 bytes.
The old conditional timeline and unchanged flow reads used 21,925 and 2,558 bytes.

- [ ] Reduce egress on unchanged Bill refreshes with Savings timeline revalidation. The Oakridge
  Dev trace measured 23,379 PostgreSQL protocol bytes for the conditional bill and timeline
  reads together, compared with 22,745 bytes for the old conditional timeline and unchanged
  flow reads. This sample assumes the phone already has current flows.
- [ ] Repeat Oakridge's Bill, Home, widget and offline relaunch checks on the server-only build
  (device). TestFlight builds 11–14 (2026-11-30 to 2026-12-02) all postdate the server-only bill (#479) and
  the shadow reporter removal (#480). On 2026-12-04 the Prod server bill (deploy `ffd31073`, read through
  MCP `get_current_bill`) returned Oakridge's $54.55 with OFF_PEAK 532.853 kWh and ON_PEAK −5.681 kWh,
  data through 9:05 p.m. Still to do on the phone: Bill and Home match that figure, the widget shows it,
  and a force-quit and offline relaunch keeps it.
- [ ] Compare the inputs to the cycle-end forecasts. Oakridge showed 502.4 kWh off-peak and
  52.6 kWh on-peak on iOS, compared with 497.2 and 49.8 kWh on the web (2026-11-29). Both run the
  same PWUsageCore `BillOutlook` on the same server `outlook` history and server household pattern,
  so a gap comes from inputs that are not shared, not from the pricing code:
  (1) the solar forecast: iOS uses its own Open-Meteo batch and correction (`pricingForecastIntervals`),
  the web uses the server snapshot (see the [parity notes](docs/plans/2026-11-29-ios-web-solar-forecast-parity.md#independent-refreshes));
  (2) the planning context's age: iOS caches `load-planning-context` for up to 24 hours
  (`planningContextLifetime`), the web builds it on every render; (3) the evaluation instant.
  Code reading on 2026-12-04 found no other difference. To close this, capture both at the same
  minute on a phone build with fresh planning context and compare the forecast intervals; only a gap
  that remains with matched forecast and context is a bug.

## Server Solar Health, Savings, and Payback

- [x] Scheduled refresh in Prod (checked 2026-12-04, deploy `ffd31073`): the `solar-analysis-trigger` pg_cron
  job runs every 10 minutes (739 succeeded since 2026-11-30). Oakridge's snapshot refreshed about hourly:
  history 2023-11-14 to 2026-12-04, coverage complete, 8.4 KB result, no weather requests on the recent runs.
  Recent `solar-analysis.refresh` runs took 16–29 s (`healthMs` 12–24 s, 1 of 37 Savings cycles recomputed).
  The 21 `IO_DEADLINE_EXCEEDED` failures were all on 2026-11-30, before the checkpoint release (#526).
  Since #608, Solar Health covers completed months only, so the health year recomputes once a month;
  Savings still refreshes hourly.
- [x] Cached reads in Prod (checked 2026-12-07): a read past Oakridge's demand window returned 200 in 961 ms
  (warm reads 542 ms) at 21:51 UTC and queued a refresh (`requested_at` set to `next_check_at`). The 21:53
  tick published it in 28.1 s with `saved: true`.
- [ ] Verify the web panels and System Costs editing on deployed Oakridge Dev (needs a signed-in browser).
  Prod and Dev each hold Oakridge's two System Costs rows (last saved 2026-11-19); nothing was edited.
- [ ] Verify the server-backed iOS screens on a signed-in device after the snapshot worker deploys. Check first-open
  pending analysis, Savings and Payback through a billing-cycle rollover, the Solar Health inspector, and offline relaunch.
  The cutover and fixture tests are in `feat/ios-server-solar-analysis` (#558, merged 2026-12-04). No
  TestFlight build has it yet: the latest is build 14, uploaded 2026-12-02. Upload a build first.

## Fixed comparison plans follow-ups (2026-11-22, branch `claude/fixed-comparison-rate-plans-59321e`)

Spec: [docs/superpowers/specs/2026-11-22-fixed-comparison-in-rate-plans-design.md](docs/superpowers/specs/2026-11-22-fixed-comparison-in-rate-plans-design.md).

- [ ] **iOS Savings cost table:** redesign the Bill and Solar System savings cards as a cost table: No Solar / Solar only / Solar + Powerwall, each on the fixed comparison plan and on your rate plan. The web already shows this table. Fold in the old copy "On a fixed rate plan, your system would have…" (`SavingsPresentation.swift`), which should say "fixed comparison plan".
- [ ] **Moving a follow before the first estimate run:** when the owner moves a followed utility plan to a later start, the earlier range is kept by re-tagging its estimated rows as owner rows. If the estimate job hasn't laid those rows yet, that range falls back to the utility default. Consider expanding the old label over that range instead.

## Sync to Tesla follow-ups (2026-11-20, branch `claude/tesla-tou-write-probe`)

Spec: [docs/superpowers/specs/2026-11-19-sync-rate-plan-to-tesla-design.md](docs/superpowers/specs/2026-11-19-sync-rate-plan-to-tesla-design.md). Probe notes: [docs/tesla-tou-write-probe.md](docs/tesla-tou-write-probe.md).

- The owner confirmed on 2026-12-04 that Sync to Tesla works.
- [ ] **Settle unconfirmed sends without a person:** PWUsage has no scheduled tariff import, so an unconfirmed send settles only when the app pulls Tesla's plan (opening the rate plan screen, or Check Tesla). Consider a light scheduled check if unconfirmed sends linger.

## Rate plan selection follow-ups (2026-11-17, branch `feat/rate-plan-selection`)

- [ ] **Review date-only edits and deletes on iOS:** "Edit Dates" and "Delete" on plan cards still call the legacy PATCH/DELETE routes without a review. The reviewed editor can't shorten a plan (a selection keeps coverage outside its range), so it sends owners to Edit Dates; a reviewed shortening needs the server to accept the edited period as the replacement target.
- [ ] **Record when Tesla was last read:** the mismatch banner can only say when the Tesla plan was last *saved* (`Tariff.updated`); an unchanged sync records nothing. A last-checked time would let it say how fresh the comparison is.

## iOS: Savings Phase 3 return on investment follow-ups (2026-11-17, branch `claude/savings-phase-3-roi`)

Payback, System Costs and the Powerwall install date (spec and plan are local to the branch's SDD notes).

- [ ] **Owner's live check on beta (ruling 9):** after PR #381's server deploys, save system costs on the Oakridge site, relaunch, confirm they persist, and confirm a second account on the site sees them. Do this before merging PR 2.
- [ ] **Manual simulator pass of System Costs and Payback:** check the sheet and section in light and dark and at the largest Dynamic Type. The automated pass got stuck on the demo fixed-rate sheet, likely pre-existing; reproduce at `57d2fed4` first.
- [ ] **Battery capacity from the gateway:** replace the fixed 3% a year fade and 30% floor with the usable capacity from the gateway reading once it exists (spec §7.3).

## Web rate plan editor follow-ups (2026-11-29, branch `feat/web-rate-plan-editor`)

Design: [Web editor](docs/plans/2026-11-17-rate-plan-selection-design.md#web-editor-2026-11-29).

- [ ] **Live Dev check of the web editor in a browser:** the server flow was verified on Dev on 2026-11-29 (Oakridge: Option A from Nov 1, 2025 ongoing, replacing two plans, reprice of 45 days, bill $53.85/$80.63 → $30.83/$65.48, then reverted to the original plans and bill). Still to do: click through the same flow signed in on the beta preview deploy.
- [ ] **Date-only edits and deletes on the web:** like iOS, the reviewed editor can't shorten a plan; the web has no Edit Dates or Delete yet.

## iOS: Solar Health follow-ups from the degradation backtest (2026-11-13)

See the [results](docs/plans/2026-11-13-solar-degradation-backtest-results.md).

- [ ] **Undated added system:** with no install date entered, a manual reference reads an added array as +33%/yr growth. Consider step detection or a prompt for the date.

## iOS: dark-mode contrast of the tall rate bar (2026-11-09)

- [ ] **Make the unhighlighted part of the tall bar readable in dark mode:** the region without the highlight is dark grey and hard to see. Which bar and which screen is still unconfirmed (likely the Smart Shift rate chart); ask for a screenshot first. Use the theming vars (see `Color.emphasis`), not a hardcoded grey.

## iOS refresh rollout gates (2026-11-05, branch `codex/ios-refresh-egress`)

- [ ] **Measure hosted egress before removing the manual cooldown:** run `mobile-route-egress-trace.test.ts` against a database with the Dev marker, record the headroom in [the plan](docs/plans/2026-11-05-ios-refresh-and-database-egress.md), and only then consider `MOBILE_MANUAL_IMPORT_NO_COOLDOWN=true` in production. Until then the 15-second floor stays.
- [ ] **Finish phone checks on the refresh states:** on beta (2026-11-05), a cold launch recovered Home without a pull, repeat pulls showed no warning, and a long return looked fine. Still unobserved: a pending or failed import explaining itself and clearing, and the empty day before Tesla's first sample after midnight. If the warning recurs, the `mobile.history.checked` log has the import outcome and source times.

## iOS demo mode v2 (2026-11-01, branch `ios-demo-mode-impl`)

v1 ships the read-only demo (see `cmd/ios-app/README.md#demo-mode`); these were deferred:

- [ ] **Simulated hold Live Activity:** start a local-only Lock Screen / Dynamic Island activity for the demo hold, with no APNs registration and nothing that survives the demo.
- [ ] **Demo site in the Control Center control:** offer the sample home in the Battery Saver control's site picker without writing it to `BatteryHoldControlSiteStore`, and route it into the demo.

## App Store license agreement (2026-11-02)

- [ ] **Write PWUsage's own license terms before App Store launch:** TestFlight (build 5) uses Apple's standard beta terms because the License Agreement field in TestFlight Test Information is blank, and the web app has `/privacy` but no terms or EULA page. Draft terms that say the bill, savings and Smart Shift figures are estimates, not billing or financial advice, and cover the Tesla account dependency and battery hold commands. Then put them in App Store Connect's custom EULA (and TestFlight's License Agreement field if wanted), and consider a matching `/terms` page.

## iOS: App Store review prompt (2026-11-02)

- [ ] **Ask for a rating at a good moment:** the app never calls StoreKit's `requestReview`, so a new listing gets few ratings. Call it once after a positive moment (a Smart Shift saving, or a few days of use with a fresh bill estimate), never after an error, a sign-in, a demo session, or the first launch. iOS caps prompts at three a year and may show nothing, so never tie UI to it; remember the last-asked version in defaults so it's asked at most once per version.

## App Store campaign links (2026-11-02, optional)

- [ ] **Tag App Store links by source:** if the app is shared from the website or a forum, generate links with a campaign tag in App Store Connect (App Analytics → Acquisition → Campaigns, "Generate a Campaign Link") so Analytics shows which source brought in each download. Use one campaign name per place, e.g. the `/about` page's App Store badge vs. a forum post.

## Future iOS widgets

**Note (updated 2026-11-02):** Keep the `MobileLoginHandoff` table as a one-time PKCE sign-in exchange. Widgets use the resulting `site_auth` session, never handoff codes or Tesla credentials. See [the authorization design](docs/plans/2026-09-24-ios-widget-authorization-design.md) for rationale and edge cases.

- [ ] **Legacy tokens:** `resolveAuth` still trusts JWT claims for tokens without `sub` (pre-PR #86). Drop that branch once no such tokens can still be valid.
- [ ] **More read-only widgets:** monthly bill estimate, and car-charge advice based primarily on bill impact and tariff. The advice recommends whether to charge; it does not control charging. Add a compact server-side charge-advice contract so tariff and billing rules stay consistent with the site. Show stale readings with their original timestamps.
- [ ] **Add the interactive hold only after write safeguards:** The Control Center control only opens the app today. A `Hold battery` App Intent would start the existing automatic load-ended hold with its eight-hour backstop. Require local device authentication on tap and fresh server authorization before the Tesla command. Use server-fetched SoC/reserve; at 85–95% SoC, open the app for an explicit 80% or 100% choice. Make repeated/concurrent taps idempotent or serialized *before* the first Tesla write. Reject cross-origin browser writes without rejecting native requests that have no `Origin` header. Show the confirmed hold state and clear errors rather than optimistic success.
- [ ] **Validate the end-to-end lifecycle of that intent:** locked-device tap, expired/revoked sessions, changed site access, failed refresh, duplicate taps, and restore after the car load ends.

## iOS: macOS/tvOS readiness (2026-10-16)

Audit and evidence: [multiplatform readiness audit](docs/superpowers/specs/2026-10-16-multiplatform-readiness-audit.md). Item numbers below refer to its "Ordered refactors" table. No port is in progress.

- [ ] **Cheap seams, partly covered by the nav rework (items 1, 3, 5):** colour shim replacing the 24 `Color(uiColor:)` uses, semantic toolbar placements and an inline-title wrapper, and an `AppTab` enum. The [nav design](docs/superpowers/specs/2026-10-16-ios-sidebar-navigation-design.md) ("Platform portability") covers these in the files it touches only; finish the rest (untouched views, Shared tiles, widget files) opportunistically.
- [ ] **Seams follow-up PR, after the nav rework lands (items 2, 4, 6, 7, 8):** move `PWUsageAppModel` and `PWUsageApplicationAPI` out of the `@main` file, put the auth presentation anchor and `UIPasteboard` behind platform helpers (plus a `kSecUseDataProtectionKeychain` helper), add a `WidgetReloading` protocol for the `WidgetCenter`/`ControlCenter` calls, split `BatteryHoldActivityAttributes.ContentState` from ActivityKit, and use SwiftUI window sizing instead of `UIWindowScene.sizeRestrictions`. Touches `PWUsageApp.swift`, `MobileAuthService.swift`, `DashboardCache.swift`, so wait for the rework to avoid view conflicts.
- [ ] **tvOS device-code login spec (item 13), blocked on a product decision:** `ASWebAuthenticationSession` is unavailable on tvOS. Spec a QR plus short-code flow reusing the `MobileLoginHandoff` PKCE exchange (`/api/mobile/device`, `/login/device`, poll, `/auth/tesla-callback` branch) and Keychain-stored session token. Needs a security decision on session storage before building.
- [ ] **Revisit if we pursue Mac or TV (items 9–12, 14):** storage abstraction, `Shared/` reorganisation, `PWUsageCore` Swift package, native macOS target (menu bar extra, widgets), tvOS app. Unverified until then: tvOS cookie persistence, macOS app-group id format, `ControlCenter` macOS 26 requirement.

## iOS: Smart Shift polish (2026-10-18, branch `claude/smart-shift-energy-weather-5de814`)

- [ ] **Smart Shift polish from the branch review:**
  - "Covers all of this run" ignores periods the run crosses into.
  - After picking a Job, adding or editing another in Manage Jobs doesn't switch the card to it.
  - "Rate periods" omits a tariff period that has no balance yet.
  - A future energy source time shows the generic "can't compare" sentence.
  - VoiceOver reads "plus 18 kWh banked now".
  - At accessibility text sizes the cost bars can be squeezed out.
  - Six Jobs per pass now cost about 10 ms on the simulator (forecast, history or flat) since one plan is shared across the pass (branch `claude/smart-shift-bill-date-projection-2f834d`); cache per-Job savings only if devices still show hitches.

## Smart Shift bill-date projection follow-ups (2026-10-18, branch `claude/smart-shift-bill-date-projection-2f834d`)

Smart Shift now projects rate-period banks to the bill date from 7 days of Solcast and the site's last 28 days of grid history. See the [design](docs/superpowers/specs/2026-10-18-smart-shift-cycle-projection-design.md).

- [ ] **Backfill and per-slot rollups:** the projection reads whatever raw 5-minute history a site has (28 days, about 835 KB per read for Oakridge, memoised per site per day). A new or patchy site gets flat banks or a noisy dull day until history fills in. Do this as part of the rollup-storage migration (the R2 archive above moves payload bytes only; per-slot rollups are still open), and read the household pattern from rollups once they exist.
- [ ] **A measured 1-in-4 cloudy *week* for the cautious history:** the phone approximates one by moving each typical slot 1/√7 of the way toward the server's 1-in-4 dull day, which assumes days are independent (real cloudy spells cluster). Replace it with weeks ranked from months of history once backfill lands.
- [ ] **14-day projected-bill views using `pv_estimate10`:** a separate PR. The per-slot solar history (`solarKw`) added here is meant to feed it and to compare Solcast against what the roof actually did.

## Automatic solar forecast (2026-10-27)

The server is again the one place for a site's home location, layout and onboarding; see the [server solar setup spec](docs/superpowers/specs/2026-11-28-server-solar-setup-design.md). Solar history is available to every user with access to their site. See the [spec](docs/superpowers/specs/2026-10-27-auto-solar-forecast-design.md) and the [on-device plan](docs/superpowers/plans/2026-10-30-on-device-solar-layout.md).

- [x] **Server solar setup (b), iOS read/write and upload:** wire types and mapping, the server layout cache, writes through the routes, upload ledger, reveal ack, server-driven progress, iCloud sync stopped except one-time read, copy and demo fixtures. Also fixed the onboarding check after a detection to judge the row it kept, so a kept medium layout keeps improving toward high.
- [ ] **Server solar setup, parked:** an imported row's `attempted_at`/`detected_at` describe the upload time, and a step already running can race the import's reactivation (only sites that already have rows).
- [ ] **Verify forecasts after the item 2 upgrade:** once iOS reads and imports shared setup, upgrade a signed-in phone with a saved layout and confirm the first on-device forecast. Change the layout through the web and confirm that the next iOS lookup drops the previous batch. The [forecast parity notes](docs/plans/2026-11-29-ios-web-solar-forecast-parity.md) cover matched inputs and the verified request paths (2026-11-29, `fix/ios-web-solar-forecast-parity`).
- [x] **Server solar setup (c), remove on-device detection and onboarding:** the spec's section 6 deletions, Periphery clean. Follow-ups from (b):
  - [x] Seed the user-started older-history walk (`SiteDeepHistory`) from the server's onboarding (`SiteDeepHistoryStart`: below the year the phone syncs and the server onboards) instead of local onboarding progress.
  - [x] Delete the now-dead unsynced markers in `SolarLayoutRecordStore` and the serializer's upload helpers.
  - [x] Debug "Ignore Existing Layout" removed (with the background-pass rows).
- [x] **Server solar setup (d), remove CloudKit:** iCloud layout sync, the phone's layout records, the one-time upload and its ledger, the iCloud entitlement, and the retired background task identifiers. Launch maintenance deletes the files and defaults they left.

- [ ] **Provider decision rule:** Open-Meteo is the preferred automatic beta provider. A retrospective Oakridge backtest found corrected Open-Meteo beat the 14-day history median on daily and hourly error across 996 days, but used fixed-lead weather data and one site. Before wider release, score at least 20 matched prospective day-ahead forecasts against the same baseline on both daily and hourly error. The local capture and scoring tools are in `.forecast-compare/`.
- [ ] **Location check threshold:** the solar-noon check flags a location more than 3° of longitude off (not the spec's 1.5°): terrain shifts one research site's sunrise/sunset edges by ~2.4°. Revisit with more sites.

## Single compact store follow-ups (2026-10-27)

Day records are the only energy history: raw `EnergyData`, the archive job, trim/restore and the v1 conversion were removed with `20261027120000_drop_energy_data` (cutover log in `docs/plans/2026-10-24-day-record-v2.md`). Before the drop, every raw day had a v2 record, no v1 record remained, and the three tokened sites with older history (268546532166, 2252435048108360, 2252472664568676) were backfilled from Tesla to install.

- [ ] **Re-status stale `open` days:** 62 records on 15 revoked sites (days 2026-10-10 to 10-18) stay `open` because nothing refetches them. Mark open days older than the gap-heal window `gapped`, or let a re-auth refetch them.
- [ ] **Sites with no day records:** the history backfill (below) skips the ~37 connected sites that never wrote a record (≈ 40k days). Decide whether to backfill them once the quota allows, or leave them until their owners come back.
- **Existing settled gaps:** the cutover recorded 511 gapped days on revoked sites. `gapped` records stay settled on re-auth; the recovery cron repairs missing and open days, not every historical gap. Revisiting settled gaps requires an explicit repair policy.

## Day-record R2 archive follow-ups (rolled out 2026-11-30)

Settled day-record payloads now live in Cloudflare R2 for all sites, with year roll-up on; rows and summaries stay in Postgres. Design: [spec](docs/superpowers/specs/2026-11-28-day-record-r2-archive-design.md); rationale in [`DesignDecisions.md`](DesignDecisions.md).

Results: 7,008 day records from 50 sites archived; `EnergyDayArchive` went from 29 MB to 9.7 MB and the Prod database from 98 MB to 79 MB. Reading one day from R2 added about 60-75 ms in Prod, and year objects were no slower than monthly ones.

- [ ] **Time a full-year read:** only one-day reads were timed in Prod (and up to three months on Dev, through the store rather than a route). The spec's bar is a cold year no more than about 300 ms slower than before.
- [ ] **Check the first full-history Dev copy (`chore/dev-copy-full-history`):** in that PR's `verify-db`, confirm "Copy Archive Objects to Dev Bucket" copies ~210 objects and passes, "Report Dev DB Size" shows about 60 MB, and a multi-year Oakridge read works on beta. The 45-day copy already ran it once (Dev's archived rows point at `pwusage-history-dev`).
- [ ] **Confirm the uncached history read in Prod (`perf/archive-month-cache`):** the settled-month data cache is gone and reads go straight to Postgres and R2. After deploy, compare `solar-analysis.refresh` `daysReadMs` for Oakridge (~3.3 s sequential before #505; estimated ~0.5 s now) and check `readDbMs`/`readR2Ms`/`readR2Requests`/`readR2Bytes`/`readDecodeMs`, plus `request.completed` for `/api/site/[id]/days` (and the share of `status: 304` / `notModified` revalidations since `perf/days-client-cache`). Expect a few GETs per multi-year read once years are rolled up. If `readR2Ms` dominates, cache compressed payloads (not decoded JSON); see `DesignDecisions.md`, "Day-record archive in R2".
- [ ] **Solar Health current year (~20 s on Vercel):** Savings is now per-cycle cached and reads only the years it
  prices (`perf/solar-analysis-years`), so Solar Health's current year, recomputed whenever today's data
  changes, is the floor of a refresh (`healthMs`, `healthFinishMs`). Splitting the current year by month or
  skipping it while only today changed would be the next step if refreshes creep toward the budget.

## DB egress: remaining reduction candidates

The July 2026 Supabase egress spike was traced to site queries duplicating wide
columns (Site.json, Tesla tokens, live_status_cache) across the tariff join
fan-out on the TRMNL markup hot path; that and the markup route's duplicate
usage-by-TOU fetch were fixed (2026-07-18, branch `claude/db-egress-spike-eie52j`).
Per-poll cost on this path is amplified: `DataSyncer` retries up to 15× per stage,
2 stages, re-running hourly.
Candidates that remain, in rough value order:

- **Live-status cache churn:** `claimLiveRefresh`/`updateLiveStatusCache`
  invalidate the in-memory site cache roughly every 14–16 min per site, so the
  15-min site cache rarely survives. Consider a narrow update that doesn't
  nuke the whole cached site, or a short-TTL request-scoped reread.
  **Correction (2026-10-01):** this does *not* affect the TRMNL markup path —
  `getSitesWithTariffs` bypasses the cache entirely when `includeTokens` is set
  (`site-repo.ts:43-47`), and the markup route always sets it. The value is in
  the web/dashboard/iOS paths. Cheapest of these items (~5 lines), but not a
  hot-path win. A third invalidator exists that this item omits:
  `releaseLiveRefreshClaim` (`site-repo.ts:364-371`).
- **All tariff versions fetched per markup poll** (`getTariffsForSite` /
  `getSchedulesForSite`, intentionally unfiltered for historical name
  resolution). Version count grows monotonically (append-only); if it gets
  large, resolve names via a slimmer projection or cache the version list.
  **Sized 2026-10-01:** 1–2 tariff rows and 6–48 schedule rows per site, and
  `addTariffVersion` only inserts when `tariffContentHash` differs, so a stable
  tariff never grows the table. Lowest value of the candidates; skip unless a
  site's version count actually climbs.
- **`getCycleAggregates` was the top compute cost, not egress** — re-added
  2026-10-01; it was in the 2026-07-19 postmortem but never made it onto this
  list. `energy-repo.ts:600` still re-aggregates the whole cycle per 15-min poll.
  Live `pg_stat_statements` on production before the index changes: **327
  calls, 849 ms mean, 278 s total** — the heaviest non-`net.http_get` statement
  measured. The original postmortem claimed the `(site_id, timestamp)` index
  "already exists, so the only lever is a pre-aggregated daily rollup". Later
  `EXPLAIN (ANALYZE, BUFFERS)` showed the planner *ignoring* `idx_energy_site_ts`
  in favour of the single-column `idx_energy_timestamp`, discarding ~120k rows
  per call on the `site_id` filter (~61k buffers, ~120–180 ms) to return ~43
  rows.
  **Update 2026-10-25:** `idx_energy_timestamp` is gone (dropped on Prod/Dev
  2026-10-24 and removed by migration `20261024120000`), and both timestamp
  indexes were reindexed, so the planner can no longer choose that path. A
  30-day Prod `EXPLAIN (ANALYZE, BUFFERS)` (8,640 rows, one site) now uses
  `idx_energy_site_ts`: 729 buffers (~6 MB), ~104 ms. The remaining cost is the
  bitmap heap scan plus sort, not a wrong index. `pg_stat_statements` was last
  reset 2026-07-18, so the old 849 ms mean predates these changes. Re-measure a
  full cycle and only escalate to `EnergyDailyAggregate` if ~100 ms per call is
  still material.
- **`getRawEnergyData` is the top egress line** — re-added 2026-10-01, same
  origin. `energy-repo.ts:633` still ships every 5-min row in the window. The
  original postmortem framing ("sum in SQL") is wrong: the markup route uses
  today's raw rows for three things, and **per-TOU bill pricing walks each row
  through `schedule.getTariffPeriod(ts)`**, so a scalar `SUM` cannot replace it.
  The realistic reduction is a `GROUP BY tariff_schedule_id` partial aggregate —
  the same shape `getCycleAggregates` returns — which could serve both the bill
  split and `sumTodayRows`, and is only safe when `showEnergyChart` is false.
  **Sized 2026-10-01:** `showEnergyChart` defaults to **true**, so the gate only
  fires for users who explicitly disabled the chart. Check how many TRMNL
  installs have it off before sizing this.
- **Egress signal: partially landed (2026-12-07).** `scripts/check-pg-stat-statements.ts`
  reports the top statements by rows/total time from the dev database (guarded like the
  other egress scripts: DEV_DATABASE_URL required, refuses production, dev marker verified),
  and a weekly GitHub Actions job (`.github/workflows/egress-check.yml`) runs it Sundays
  07:00 UTC, posting the report to the #egress Discord channel via `DISCORD_EGRESS_WEBHOOK_URL`
  (skipped with a warning if the secret is unset). Remaining: the signal only covers the dev
  copy (production has no pg_stat_statements guarantee and must not be queried by this
  script), and there is no Supabase egress alert at ~50% of tier — infra config, not in the repo.

## Live Activity delivery (battery hold Tasks 5–6)

Task 5 (APNs sender and delivery trigger) landed the claim/acknowledge contract, the
`ended`-row token clearing and the terminal backoff bypass; see
[`docs/battery-hold-live-activity-delivery.md`](./docs/battery-hold-live-activity-delivery.md).
Delete items as they land.

- [ ] **Smaller deferred items:** token rotation leaves a `current` row current, so the new token gets nothing until the next desired change (ActivityKit keeps the shown content, so this is believed fine; confirm on device in Task 6); no `Origin` check on DELETE and no body size cap; optional `register` assertion in the in-window terminal route test; the slow-reconcile test (5 s) is shorter than the 10 s restore deadline (the ordering test already pins placement); no test for the cross-user same-registration-id case; a theoretical deadlock between the no-id and per-hold syncs is bounded by `lock_timeout` and caught. iOS presents `status = 'active'` with the `restoring` phase or a `restore_reason` as "Restoring" (`BatteryHoldActivityPresentation`).
- [ ] **Rows that lose access stay pending until expiry.** The claim skips them (no push), and expiry clears their token within 12 hours. Disabling at claim time would also strand a user whose `is_active` flips back after a Tesla re-login, so this was left as is.
- [ ] **Design note before the plan finishes:** add a `DesignDecisions.md` section for the activity bookkeeping invariants: SQL-side monotonic guards in `syncDesired`, bookkeeping only after lease release and outside restore deadlines, the periodic no-id reconcile as the recovery path, production APNs only when `VERCEL_ENV === 'production'` (gated at registration and claim), the dev copy deleting all activity rows, owner-conditioned advance-only acknowledgement, data-time APNs timestamps, and "accepted is not delivered".

## Remove Temporal polyfill after Vercel supports Node 26 (2026-10-01: blocked on Vercel, not on Node)

`src/lib/billing-cycle.ts` and five other modules use `@js-temporal/polyfill` for
timezone-aware date arithmetic. Native `Temporal` would let us drop the dependency
and the import cost. It is **not** actionable yet, and the blocker is Vercel rather
than Node's release schedule — the older framing of this item ("once Node.js 26
reaches LTS") was wrong on both counts.

**Verified 2026-10-01 by running each interpreter, not by reading docs:**

| Node | `'Temporal' in globalThis` |
| --- | --- |
| 24.21.0 (Vercel Functions default) | **false** — only under `--harmony-temporal` |
| 25.9.0 | **false** |
| 26.10.0 | true |

- Temporal was unflagged by default in **Node 26 only** (V8 14.6). Node 24 and 25
  require `--harmony-temporal`, which is not a production option.
- **Vercel Functions offer only 24.x / 22.x / 20.x.** Node 26 is available on
  Vercel *Sandboxes*, which is a different product and does not affect this app.
- `cmd/next-app/package.json` declares `engines.node: ">=24.0.0"`, which Vercel's
  own mapping table resolves to the latest **24.x**.

**Change, once Vercel lists 26.x for Functions:** bump `engines.node`, replace
`import { Temporal } from '@js-temporal/polyfill'` with the global (all six call
sites are server-side — no `'use client'` — so there is no browser-polyfill
concern), then remove the dependency. Re-run the billing-cycle and
load-planning-context tests: `date_trunc`-style DST behavior is the risk, not the
API surface.

Do not "unblock" this with `NODE_OPTIONS=--harmony-temporal`; that would put
billing-window date math on a V8 experimental flag.

## Upgrade ESLint to v10 (blocked upstream)

`eslint` is pinned at `^9` because `eslint-config-next` bundles `eslint-plugin-react@7.37.5` (latest), whose eslint peer range caps at `^9.7`. ESLint 10 removed `context.getFilename()`, which that plugin still calls, so `npm run lint` crashes under v10. This is not a config-format issue — the repo already uses flat config (`eslint.config.mjs`).

**Change:** Once `eslint-plugin-react` (and `eslint-config-next`) declare eslint 10 support, bump `eslint` to `^10` and re-run `npm run lint`.

## Tesla OAuth: JWKS transport failures surface as `invalid-id-token`

Transport/5xx failures on the **JWKS** leg of `handleTeslaCallback` (`tesla-auth-service.ts`) still return
`invalid-id-token`, conflating a Tesla outage with an invalid login.

## Tesla OAuth: manual JWKS well-known key validation (paused 2026-10-25)

**Do not retry without new evidence.** We have attempted to validate Tesla's
published well-known key sets more directly a few times. Each attempt ran into
the `kid` on issued tokens not being present in the published set at the time we
checked, which makes stricter validation fail or pushes logins onto the degraded
`KidNotFoundError` path.

The current design deliberately delegates lookup to `jwks-rsa`: it refetches on
an unknown `kid`, rate-limits that refetch, and serves the bounded stale cache
during an outage. `handleTeslaCallback` only bypasses signature verification for
a confirmed `SigningKeyNotFoundError`, then validates claims and calls
`getUserInfo` over authenticated TLS.

**Revisit when:** Tesla reports a fix, or we can reproduce a mismatch against a
live issued token and both the `/nts` and `/v3` key sets. Capture the token
`kid`, the discovery `jwks_uri`, and both key-set contents before proposing a
change. Related historical work: #92, #104, #118.

## Tesla OAuth: consider `require_requested_scopes` (2026-09-30, PR #118)

`prompt_missing_scopes=true` (set in PR #118) prompts for scopes the user has not granted
but **cannot** silently grant them. The sibling `require_requested_scopes` ("user must
authorize all requested scopes to proceed") is not set.

Latent today because the scope set is static (`tesla-authorize-url.ts`, hardcoded
`openid energy_device_data offline_access user_data energy_cmds`). **If a scope is
ever added**, a user who *declines* still completes login with a partial grant, and
the app fails later at point-of-use instead of at login. Decide the policy before the
first scope addition.

**Change:** set `require_requested_scopes` alongside `prompt_missing_scopes`, or document
why a partial grant is acceptable.

## Extend Smart Shift across separate tariff balances

Bill Outlook and the Smart Shift timeline resolve effective plans by site-local date.
Smart Shift ends a comparison at a plan-name change or an incompatible price change within
a period. It currently receives one set of period balances and prices each balance with one
buy/sell pair. To compare jobs across those boundaries, carry tariff-name and time-of-use
balances through the planner and model netting across rate versions consistently with Bill
Outlook. Cover a change with identical period names and a same-plan revision with different rates.
