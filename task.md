# Site history onboarding

Approved design: docs/plans/2026-11-02-history-onboarding-design.md
Implementation plan: docs/plans/2026-11-02-history-onboarding.md

- [x] Bounded fill on `POST /api/mobile/solar-history` (separate history-backfill endpoint removed), Tesla throttle surfaced as 529 + `Retry-After`.
- [x] Detector readiness (`SolarLayoutDetector.readiness`, the producing-day gate on the samples, no fit) and typed `shortfall` + `historyOutlook` feedback.
- [x] On-device job (`SiteHistoryOnboarding`): persisted cursor, retry/backoff, account Tesla throttle, checkpoint decisions; fill API, history merge, forced detection.
- [x] Integrate foreground and background lifecycle (`SiteHistoryOnboardingLifecycle`, `BackgroundSiteHistoryOnboarding` processing task, resume on sign-in/reconnect, cleanup on sign-out).
- [x] Add Settings history details and tab accessory (`SiteHistoryView`, `SiteHistoryPresentation`, iOS 26.1 `tabViewBottomAccessory`).
- [x] Add reversible Dev setup/restore scripts and device reset (`scripts/dev-history-reset.sh`, `dev-history-restore.sh`, Debug Site History section).
- [ ] Run required iOS/server verification and commit verified changes.

Current state: everything through Task 7 is implemented and tested. Remaining: Task 6, the real-device run on Beta/Dev following `cmd/next-app/scripts/dev-history-reset.md` (needs this branch's server deployed to Beta, which the PR preview provides).

# Solar System experience

Plan: docs/plans/2026-11-02-solar-system-experience.md

- [x] Clear-day pass (`SolarLayoutDetector.classifyDays`, parity with `detect`, Debug timing).
- [x] Day ledger and checkpoint record per site (cleared on sign-out and Debug reset).
- [x] Onboarding cadence and stop rules: pass every second slice, full detection on 15/40 clear or 180 producing, continue to high confidence.
- [x] Status model and presentation phases; counts from the phone's history, not the onboarding position.
- [x] Pure geometry: strip layout, wedge, hip roof, projection.
- [x] Solar System screen (merges Site History and Solar Forecast; credit moves to About).
- [x] Banner: compass, day dots, needs-location state.
- [x] Home location sheet: current location (one-time), address or ZIP search, map pin.
- [x] Verification: suites, lint, Release build, simulator states (loading, waiting, needs location, improving, final; light/dark, AX text, Reduce Motion, location sheet search and map).

Current state: Tasks 1–9 are implemented and verified on the simulator. Remaining for the user: the real-device run on Beta (`cmd/next-app/scripts/dev-history-reset.md`), including the clear-day pass's Debug timing on an iPhone 18 Pro and the oldest phone available; the cadence stays every second slice until those numbers say otherwise.

# Shared site membership (2026-11-08)

Design: docs/superpowers/specs/2026-11-08-shared-site-membership-design.md
Branch: codex/shared-site-membership

- [x] Create and locally rerun the membership schema migration.
- [x] Add a physical-hardware Battery Saver start lease and reject starts while another row has an active hold.
- [x] Resolve `/profile` from the signed-in account.
- [x] Pin site clients to their selected account; reconcile stale site rows after a successful Tesla product list; keep new hardware IDs; guard reserve settle across duplicate rows; retire expired holds only when nobody can restore; add disposable PostgreSQL regression tests.
- [x] Attribute TRMNL installs to the signed-in installer and sync webhook email only to that account.
- [ ] Finish Phase 1: shared-safe account deletion (PR #319 is still documentation-only), fuller PostgreSQL coverage, remaining identity fixes.
- [x] Phase 2 core: pinned site clients translate all five Tesla site calls from `Site.id` to the member's fresh Tesla ID; missing mappings fail before a request. Legacy product-list access maps IDs back to pwusage sites. Disposable PostgreSQL and web tests cover re-invites and endpoint URLs.
- [ ] Finish Phase 2: remove unused site-scoped refresh helpers. The script audit found one raw `calendar_history` call in `check-soe-history.ts`; it now reads the mapped ID from the pinned request credentials.
- [ ] Phase 3: flag added off by default; site-list, Live Activity, admin user, and solar beta reads use members when enabled. Verification probes a member's own grant. Login join/re-invite, conditional removal, daily reconciliation, 14-day dead-grant cleanup, batch connection repair, outage reach-back, final rejected-request logging, and per-person Battery Saver commands are implemented with unit and disposable PostgreSQL tests. Remaining authorization and account deletion integration still need review. Do not enable the flag yet.
- [ ] Phases 4–5: product and iOS states, merge tool, rollout and documentation.

U2: The owner confirmed on 2026-11-08 that invited accounts can change the reserve with their own Tesla grant. This session did not rerun the beta script.

# Server Solar Health, Savings, and Payback

## Baseline and observed gaps

The worktree starts at origin/main commit b6708e1c. Shared solar setup landed in #478 and server-only Bill pricing landed in #479 and #480. The latter cutover still leaves Savings flow synchronization on iOS.

| Feature | Inputs to match |
| --- | --- |
| Solar Health | Chronological solar samples, site location and time zone, the shared manual layout and detected geometry, and the historical weather day exclusions. The manual health reference is stepped at array install dates. Detected geometry uses the site's best qualifying year. Compare the baseline score, findings, and annual fit outputs, including withheld results. |
| Savings | Five-minute energy flows, actual and fixed comparison tariff timelines including effective dates and holidays, site time zone and billing day, battery metadata, and component install dates. Compare the same reporting instant and include coverage, estimated days and grouped gaps. |
| Payback | The Savings cycle history and rate growth, System Costs and component start dates, and Solar Health aging evidence where available. Compare component and combined estimates and the displayed assumptions. |

`SavingsCalculator` currently prices four paths. It prices recorded flows on both timelines, and Solar only and No Solar on the fixed comparison timeline. The six-cell table requires two additional actual-plan totals. Preserve the existing four paths and their coverage semantics in the native parity comparison, and explicitly test the coverage used by the added cells.

The shared billing and forecast reactor already provides a JSON bridge pattern. A Swift 6.4.3 reactor probe under Node WASI resolved Chicago offsets to -21600 seconds in January and -18000 in July, matching native Swift. The Solar Health pass still uses CryptoKit fingerprints and a file-backed cache. Extract or inject the year cache boundary while keeping reference and per-year invalidation semantics. The reactor probe did not exercise those dependencies or either calculation.

## Server and parity work

- [ ] Establish fixtures consumed by both native Swift and the production Wasm ABI. Cover manual expansion, detected geometry, missing snow/weather data, short solar history, effective-rate changes, flow gaps, pending repricing, and measured versus default Payback assumptions.
- [ ] Compare the iOS and server input manifests before comparing result values. Use a frozen computation instant and site-local windows. For Harrison, record coverage boundaries, history and weather request counts, layout/install revisions, tariff revisions, repricing state and costs availability.
- [ ] Reuse the shared solar setup, archived day reads and tariff timeline repository. Keep the signed-in site membership check on snapshot reads. Refresh in background and publish compact result envelopes with input revision, computation time, and coverage or missing prerequisites.
- [ ] Track input revisions for history writes/backfill, repricing, layout and location, component install dates and costs, provider history, and model version. Verify that a refresh started before a newer input revision cannot overwrite the newer snapshot. Measure cold computation, warm reads, response and database bytes, weather archive requests, and forecast request counts.

## Delivery gates

- [ ] Verify Harrison calculation parity on marked Dev. The worktree's `cmd/next-app/.env.dev` passed the Dev marker check on 2026-11-29. A read-only archive query found 675 complete day records from 2025-01-23 through 2026-11-28 and one open record for 2026-11-29. Archive status establishes the available date range. Verify tariff, weather, and component-install coverage before interpreting yearly or lifetime results.
- [ ] Add the Solar Health panel to Solar System and scenario/Payback results to Bill and Solar System. Reuse the System Costs route where cost editing is needed.
- [ ] Once parity is established, use authenticated snapshots in iOS, retaining the last usable account/site result and its original timestamp across offline launch. Keep demo fixture-only. Trace the remaining history callers before deleting Savings or Health fetches. Keep automatic solar forecast on device.
- [ ] Verify web lint, typecheck, tests and build. Verify iOS lint, core and app tests, and Periphery. Update the feature READMEs and TODO.md as implementation lands.
