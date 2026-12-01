# TODO

Cross-session work that didn't fit the current focus. Pull from this list when picking up new work.

## How to use this list

When starting fresh work in this repo, check this file. If a session begins something here, leave a short note (date + branch/PR) under the item so the next session knows it's in flight. Once landed, delete the item.

## Day records follow-ups (2026-11-30, branch `feat/day-records`)

Spec: [docs/superpowers/specs/2026-11-29-day-records-route-design.md](docs/superpowers/specs/2026-11-29-day-records-route-design.md).

- [ ] **Past days on iOS:** turn on the ‹ › arrows on the day screen (`Views/Day/DayEnergyView.swift`) and add a date picker. The arrows are built but hidden until then.

## Settled-year day files follow-ups (2026-11-30, branch `feat/ios-bulk-history`)

Spec: [docs/superpowers/specs/2026-11-30-day-year-files-design.md](docs/superpowers/specs/2026-11-30-day-year-files-design.md).

- [ ] **Watch the first fill-in on Prod:** after deploy, check `yearFilesBuilt` on the `archive-history` cron
  summary each day until no candidates remain (about two weeks at 10 per pass), and that no run stops on
  budget because of them.
- [ ] **On-device check:** on Harrison, start Load Older History from a fresh install. The walk should skip
  the settled years without fills (no `POST /days` in the logs for them) and the payback and Solar Health
  views should match a fill-based install.
- [ ] **Bootstrap sync:** the first 365-day sync still pages `/days`. Use the previous year's file there
  only if first-launch timing shows it is worth it.

## History back to install follow-ups (2026-12-01, branch `feat/history-to-install`)

Spec: [docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md](docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md).

- [ ] **Turn it on in Prod:** set `HISTORY_BACKFILL_ENABLED=true` with `HISTORY_BACKFILL_SITE_IDS` = one site; after a
  day of `cron.backfill-history.completed` events (check `daysFilled`, outcomes, that the hourly archive drains the
  months), clear the allowlist. Never set it on Dev/beta.
- [ ] **Watch the quota:** expect ≈ 74 MB more per database (Prod and the full-history Dev copy both; ≈ 1.5 KB
  per archived day since `perf/day-row-footprint`). If
  `stopped: 'db-size'` shows up or the shared 500 MB gets tight, lower `HISTORY_BACKFILL_MAX_DB_MB` or trim
  the Dev copy to recent years.
- [ ] **Measure per-day fetch time:** the spec's 25–30 day estimate assumes 2–3 s per Tesla day. Compare
  `daysFilled` and `durationMs` per run and retune `SITE_MAX_TESLA_DAYS` / the 10-minute schedule.
- [ ] **Solar analysis budget with full history:** Savings is now cached per billing cycle and the refresh is
  time-budgeted (`perf/solar-analysis-years`). As sites finish the backfill, check `solar-analysis.refresh`
  and `.checkpoint`: `durationMs` should stay under ~30 s, `savingsCyclesComputed` should be 1–2 on a normal
  day, and `yearFileLoads`/`yearReaderLoads` should show settled years coming from year files. While a
  backfill is still moving the first day back, expect Savings to re-price from there each time.

## Day row footprint follow-ups (2026-12-01, branch `perf/day-row-footprint`)

Spec: [docs/superpowers/specs/2026-12-01-day-row-footprint-design.md](docs/superpowers/specs/2026-12-01-day-row-footprint-design.md).

- [ ] **Watch the compaction on Prod:** after deploy, `rowsCompacted` on the `archive-history` summary should
  drain ≈ 7.4k rows in about eight hourly passes, then stay at 0. Then check, read-only, that no archived row
  has `latest_metadata` and only `v1-conversion:` timelines remain inline.
- [ ] **Checksums as `bytea`, expand shipped (2026-12-01, branch `perf/day-checksums-bytea`):** the `*_bin` twins
  are written beside the hex columns and read first, and the archive cron's `convertDayChecksums` fills existing
  rows (≈ 7.4k, about eight hourly passes of 1,000). Still to do:
  - **Watch the conversion on Prod:** after deploy, `checksumsConverted` on the `archive-history` summary should
    drain in about eight hourly passes, then stay at 0. Then check, read-only, that none is left (expect 0):
    ```sql
    SELECT count(*) FROM "EnergyDayArchive"
    WHERE (checksum IS NOT NULL AND checksum_bin IS NULL) OR (payload_checksum IS NOT NULL AND payload_checksum_bin IS NULL)
       OR (metadata_checksum IS NOT NULL AND metadata_checksum_bin IS NULL) OR (latest_checksum IS NOT NULL AND latest_checksum_bin IS NULL);
    ```
    Run the same on Dev after its next full copy lands.
  - **Contract PR (drop the hex columns), before `HISTORY_BACKFILL_ENABLED` goes on in Prod.** Rows written
    dual-form carry both until the columns are dropped, and a dropped column's bytes stay in written tuples until
    a rewrite, so backfilling first forfeits the ≈ 100 B a day. The migration drops `checksum`, `payload_checksum`,
    `metadata_checksum` and `latest_checksum`, and must first recreate the constraints that mention them against
    the `bytea` columns (a dropped column takes its constraints with it). List them first, on a database with the
    current schema: `SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = '"EnergyDayArchive"'::regclass
    AND pg_get_constraintdef(oid) ~ 'checksum'`. Expect the empty-record check, the latest-metadata pair, the v2 metadata
    check and the `~ '^[0-9a-f]{64}$'` shape checks (`octet_length(x_bin) = 32` instead). Then `CREATE OR REPLACE` the three digest
    functions to `encode(x_bin,'hex')`, make `checksumHexSql` the same, drop `hexToBinSql`, the hex writes in
    `replaceDay`, `convertDayChecksums` and its `archive-history` step, and update the checks in tests that set
    both forms. Keep the hex form in code: the ETag, year digest and R2 index still hash hex.
- [ ] **Summaries are now the bulk** (≈ 0.8 KB a day of ≈ 1.5 KB). Look at their unique key (≈ 265 B a day)
  before anything else if the quota gets tight.

## iOS: server-synced Smart Shift Jobs follow-ups (2026-11-28)

Spec: [docs/superpowers/specs/2026-11-28-ios-jobs-server-sync-design.md](docs/superpowers/specs/2026-11-28-ios-jobs-server-sync-design.md).

- [ ] **Per-user selection:** the selected Job stays per home, shared by everyone on it. Add a per-user selection only if households complain.
- [ ] **Offline write queue:** edits made with no connection roll back with an alert rather than queueing. Add an offline write queue only if people ask for it.

## Server bill cutover (2026-11-29)

Harrison's **Bill so far** matched the web on the pre-cutover iOS build. **Energy through
10:35 a.m.** survived a force-quit and offline relaunch. The 30-day Axiom window had no
preview-pricing comparisons or mobile shadow mismatch reports. The cutover uses the existing
TypeScript bill endpoint. The Harrison Dev route and web pricing path both returned
$39.47 with identical rate-period totals. A warm bill revalidation returned 304 with
1,454 bytes of PostgreSQL protocol traffic. A cold full response used 23,847 bytes.
The old conditional timeline and unchanged flow reads used 21,925 and 2,558 bytes.

- [ ] Reduce egress on unchanged Bill refreshes with Savings timeline revalidation. The Harrison
  Dev trace measured 23,379 PostgreSQL protocol bytes for the conditional bill and timeline
  reads together, compared with 22,745 bytes for the old conditional timeline and unchanged
  flow reads. This sample assumes the phone already has current flows.
- [ ] Repeat Harrison's Bill, Home, widget and offline relaunch checks on the server-only build.
- [ ] Compare the inputs to the cycle-end forecasts. Harrison showed 502.4 kWh off-peak and
  52.6 kWh on-peak on iOS, compared with 497.2 and 49.8 kWh on the web.
- [ ] Confirm the beta build with the shadow reporter removed is in use before merging the
  server route removal.

## Server Solar Health, Savings, and Payback

- [ ] Verify scheduled refresh and cached reads once the snapshot migration and cron route deploy together. The [Dev snapshot probe](task.md#harrison-snapshot-probe) covers the worker and stored read.
- [ ] Verify the web panels and System Costs editing on deployed Harrison Dev.
- [ ] Verify the iOS cutover on the shared solar setup, including offline relaunch and device checks.

## Fixed comparison plans follow-ups (2026-11-22, branch `claude/fixed-comparison-rate-plans-59321e`)

Spec: [docs/superpowers/specs/2026-11-22-fixed-comparison-in-rate-plans-design.md](docs/superpowers/specs/2026-11-22-fixed-comparison-in-rate-plans-design.md).

- [ ] **Savings card cost table (next project):** redesign the Bill and Solar System savings cards as a cost table: No Solar / Solar only / Solar + Powerwall, each on the fixed comparison plan and on your rate plan. This was agreed as the next project and kept out of this one. Fold in the old copy "On a fixed rate plan, your system would have…" (`SavingsPresentation.swift`), which should say "fixed comparison plan".
- [ ] **Moving a follow before the first estimate run:** when the owner moves a followed utility plan to a later start, the earlier range is kept by re-tagging its estimated rows as owner rows. If the estimate job hasn't laid those rows yet, that range falls back to the utility default. Consider expanding the old label over that range instead.

## Sync to Tesla follow-ups (2026-11-20, branch `claude/tesla-tou-write-probe`)

Spec: [docs/superpowers/specs/2026-11-19-sync-rate-plan-to-tesla-design.md](docs/superpowers/specs/2026-11-19-sync-rate-plan-to-tesla-design.md). Probe notes: [docs/tesla-tou-write-probe.md](docs/tesla-tou-write-probe.md).

- [ ] **Live check on a Dev-linked site (Harrison), before release:** not yet done. The local Dev environment could not be confirmed as the Dev database (no dev marker), so no write was made. Send a one-rate change, expect "confirmed" and the banner cleared, then Restore Original Tesla Rate Plan, sync again, and confirm with the probe's read-only run that Tesla holds the original.
- [ ] **Settle unconfirmed sends without a person:** PWUsage has no scheduled tariff import, so an unconfirmed send settles only when the app pulls Tesla's plan (opening the rate plan screen, or Check Tesla). Consider a light scheduled check if unconfirmed sends linger.

## Rate plan selection follow-ups (2026-11-17, branch `feat/rate-plan-selection`)

- [ ] **Review date-only edits and deletes on iOS:** "Edit Dates" and "Delete" on plan cards still call the legacy PATCH/DELETE routes without a review. The reviewed editor can't shorten a plan (a selection keeps coverage outside its range), so it sends owners to Edit Dates; a reviewed shortening needs the server to accept the edited period as the replacement target.
- [ ] **Record when Tesla was last read:** the mismatch banner can only say when the Tesla plan was last *saved* (`Tariff.updated`); an unchanged sync records nothing. A last-checked time would let it say how fresh the comparison is.

## iOS: Savings Phase 3 return on investment follow-ups (2026-11-17, branch `claude/savings-phase-3-roi`)

Payback, System Costs and the Powerwall install date (spec and plan are local to the branch's SDD notes).

- [ ] **Owner's live check on beta (ruling 9):** after PR #381's server deploys, save system costs on the Harrison site, relaunch, confirm they persist, and confirm a second account on the site sees them. Do this before merging PR 2.
- [ ] **Manual simulator pass of System Costs and Payback:** check the sheet and section in light and dark and at the largest Dynamic Type. The automated pass got stuck on the demo fixed-rate sheet, likely pre-existing; reproduce at `57d2fed4` first.
- [ ] **Battery capacity from the gateway:** replace the fixed 3% a year fade and 30% floor with the usable capacity from the gateway reading once it exists (spec §7.3).
- [ ] **Web payback:** the web savings view needs the scenario port before a Payback section can ship there.

## Web rate plan editor follow-ups (2026-11-29, branch `feat/web-rate-plan-editor`)

Design: [Web editor](docs/plans/2026-11-17-rate-plan-selection-design.md#web-editor-2026-11-29).

- [ ] **Live Dev check of the web editor in a browser:** the server flow was verified on Dev on 2026-11-29 (Harrison: Option A from Nov 1, 2025 ongoing, replacing two plans, reprice of 45 days, bill $53.85/$80.63 → $30.83/$65.48, then reverted to the original plans and bill). Still to do: click through the same flow signed in on the beta preview deploy.
- [ ] **Web Sync to Tesla live write:** only with the owner's go-ahead for that write, on Harrison; it shares the iOS live check under Sync to Tesla follow-ups.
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

- [ ] **Backfill and per-slot rollups:** the projection reads whatever raw 5-minute history a site has (28 days, about 835 KB per read for Harrison, memoised per site per day). A new or patchy site gets flat banks or a noisy dull day until history fills in. Do this as part of the rollup-storage migration (the R2 archive above moves payload bytes only; per-slot rollups are still open), and read the household pattern from rollups once they exist.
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
- [ ] **Server backfill past one year:** server onboarding stops at one year (`reached_one_year`), and today only the phone's Load older history (through the fill route, which asks Tesla for missing days) extends a site's server history toward install. Once older history is served from snapshot files (no DB egress), the server needs its own backfill toward install, and the walk should read the files instead of the fill route.

- [ ] **Provider decision rule:** the forward capture (`.forecast-compare/capture.py`, `score.py`, local only) keeps running until it has 20+ scored days; Open-Meteo is now the preferred automatic beta provider. Before wider release, its matched day-ahead forecasts must beat the 14-day history median on both daily and hourly error; the retrospective fixed-lead Harrison backtest supports the trial but does not replace this gate.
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
- [ ] **Check the first full-history Dev copy (`chore/dev-copy-full-history`):** in that PR's `verify-db`, confirm "Copy Archive Objects to Dev Bucket" copies ~210 objects and passes, "Report Dev DB Size" shows about 60 MB, and a multi-year Harrison read works on beta. The 45-day copy already ran it once (Dev's archived rows point at `pwusage-history-dev`).
- [ ] **Confirm the uncached history read in Prod (`perf/archive-month-cache`):** the settled-month data cache is gone and reads go straight to Postgres and R2. After deploy, compare `solar-analysis.refresh` `daysReadMs` for Harrison (~3.3 s sequential before #505; estimated ~0.5 s now) and check `readDbMs`/`readR2Ms`/`readR2Requests`/`readR2Bytes`/`readDecodeMs`, plus `request.completed` for `/api/site/[id]/days` (and the share of `status: 304` / `notModified` revalidations since `perf/days-client-cache`). Expect a few GETs per multi-year read once years are rolled up. If `readR2Ms` dominates, cache compressed payloads (not decoded JSON); see `DesignDecisions.md`, "Day-record archive in R2".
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
- **No egress signal exists (re-added 2026-10-01).** The postmortem called this
  its highest-leverage prevention action and nothing was done. There is no
  `EXPLAIN` harness in the repo, and both sanctioned harnesses are dead:
  `scripts/measure-mobile-egress.ts` requires `DEV_DATABASE_URL` *and*
  `EGRESS_SITE_ID` (neither is set) and refuses production, and
  `scripts/mobile-route-egress-trace.test.ts` shares that guard and only traces
  `site-live-data` and `mobile/bill-summary` — **not** the TRMNL markup route,
  which is the hot path. This is how a 10× regression ran for a month before
  Supabase's free-tier notice surfaced it. A weekly `pg_stat_statements` check
  ordered by rows, and/or a Supabase egress alert at ~50% of tier, would catch
  the next one in days.

## Live Activity delivery (battery hold Tasks 5–6)

Task 5 (APNs sender and delivery trigger) landed the claim/acknowledge contract, the
`ended`-row token clearing and the terminal backoff bypass; see
[`docs/battery-hold-live-activity-delivery.md`](./docs/battery-hold-live-activity-delivery.md).
Delete items as they land.

- [ ] **Smaller deferred items:** token rotation leaves a `current` row current, so the new token gets nothing until the next desired change (ActivityKit keeps the shown content, so this is believed fine; confirm on device in Task 6); no `Origin` check on DELETE and no body size cap; optional `register` assertion in the in-window terminal route test; the slow-reconcile test (5 s) is shorter than the 10 s restore deadline (the ordering test already pins placement); no test for the cross-user same-registration-id case; a theoretical deadlock between the no-id and per-hold syncs is bounded by `lock_timeout` and caught. iOS presents `status = 'active'` with the `restoring` phase or a `restore_reason` as "Restoring" (`BatteryHoldActivityPresentation`).
- [ ] **Rows that lose access stay pending until expiry.** The claim skips them (no push), and expiry clears their token within 12 hours. Disabling at claim time would also strand a user whose `is_active` flips back after a Tesla re-login, so this was left as is.
- [ ] **Design note before the plan finishes:** add a `DesignDecisions.md` section for the activity bookkeeping invariants: SQL-side monotonic guards in `syncDesired`, bookkeeping only after lease release and outside restore deadlines, the periodic no-id reconcile as the recovery path, production APNs only when `VERCEL_ENV === 'production'` (gated at registration and claim), the dev copy deleting all activity rows, owner-conditioned advance-only acknowledgement, data-time APNs timestamps, and "accepted is not delivered".

## TRMNL: Loose Pending Installation Flow Note

- [ ] **Replace most-recent loose-pending matching before multi-user rollout:** two household members installing devices together can claim the wrong pending row. The opaque token check still authenticates the webhook, but matching by the most recent row is ambiguous.

- **Note (2026-07-01):** The loose-pending fallback flow (installation row with NULL `uuid` and NULL `plugin_setting_id`, claimed by the next webhook within 15 minutes) has been retained. Database inspection confirmed that loose installations still occur (most recent on June 23, 2026). This fallback remains necessary to handle cases where `plugin_setting_id` is missing from the callback URL during manual setups or when the TRMNL API `fetchMe` fails. Revisit and remove this flow if loose installs stop appearing after the manual-install path is fixed.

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

## Tesla OAuth: issuer-keyed JWKS client, and re-resolve after the discovery TTL (2026-09-30, PR #118)

Raised by review on PR #118. Both are pre-existing and unchanged by that branch, verified
against base commit `092b727`.

**1. One module-level client, keyed only by the previous issuer.**
`getOrCreateJwksClient` (`src/lib/tesla-auth-service.ts`) holds a single
`teslaJwksClient` + `lastIssuer` pair, and sets `lastIssuer` *before* awaiting
`getTeslaJwksUri(issuer)`. The racing caller does not lose immediately — each
continuation assigns and returns in one microtask, so it gets the client built for
its own issuer. The damage is **desynced module state**: a warm `/nts` client, a
`/v3` request in flight, then an `/nts` login, then the `/v3` await landing, leaves
`teslaJwksClient` holding the `/v3` key set while `lastIssuer` says `/nts`. The
**next** `/nts` login takes the false branch and verifies an `/nts` token against
the base `/v3` keys → genuine `SigningKeyNotFoundError` → `KidNotFoundError` →
the degraded path that **skips ID-token signature verification**
(`tesla-auth-service.ts:533-539`). This is the one path into that bypass which is
*not* a key-set miss. The same code also thrashes the client on issuer alternation.

**2. The 1-hour discovery TTL is never applied in the single-issuer flow.**
Once a client exists for the issuer Tesla actually uses, `issuer !== lastIssuer` is
false forever, so `getTeslaJwksUri` is never called again. Base behaved identically:
its removed `fetchFreshJwks(jwksUri)` took the *already-resolved* URI and did not
re-resolve. So if Tesla ever changes an issuer's `jwks_uri`, verification keeps
querying the old endpoint for the life of the instance. The TTL itself works
correctly when consulted (`tesla-auth-service.ts:96-98`) — the trigger is missing.
Rarely observable on serverless, where instances are short-lived.

**Change:** key clients by issuer in a `Map<string, client>` (the sibling
`discoveryCache` and `FALLBACK_JWKS_URIS` are already Maps, and
`__resetJwksClientForTests` is the single reset site to update), and rebuild the
client when the discovery entry has passed `DISCOVERY_CACHE_TTL_MS` so
`getTeslaJwksUri` is called again. Fixes both.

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

## Project rates across a plan change inside the forecast horizon (2026-11-12, PR #358)

`SiteRepo` loads one tariff (the plan in effect today), and `Schedule` prices every projected
timestamp with it. A future-dated plan that starts inside the billing cycle (up to a year ahead
is allowed) is ignored by the bill outlook and Smart Shift timeline until the day it starts,
while archive attribution switches on that date. The same limitation existed with `is_current`.

**Change:** give `Schedule` effective-dated tariffs (period ranges on `SiteWithTariffs`) and
pick the tariff per timestamp, including `boundaryMinutes()` and the timing-window key in
`mobile-bill-revision.ts`. Keep today's plan for live rates.
