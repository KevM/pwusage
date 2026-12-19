# Production readiness

Follow the [launch checklist](docs/plans/production-readiness.md). Battery Saver controls, the watchdog and reserve verification are deployed with alerts in Service failures. Verify a real readback and run the staging drills. All seven [emergency controls](docs/operations/incident-response.md#emergency-controls) are deployed and passed the [beta gate checks](docs/plans/production-readiness.md#beta-emergency-control-drill). Signed-in client, in-flight and rollback checks remain open.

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
- [ ] Compare the iOS and server input manifests before comparing result values. Use a frozen computation instant and site-local windows. For Oakridge, record coverage boundaries, history and weather request counts, layout/install revisions, tariff revisions, repricing state and costs availability.
- [ ] Reuse the shared solar setup, archived day reads and tariff timeline repository. Keep the signed-in site membership check on snapshot reads. Refresh in background and publish compact result envelopes with input revision, computation time, and coverage or missing prerequisites.
- [ ] Track input revisions for history writes/backfill, repricing, layout and location, component install dates and costs, provider history, and model version. Verify that a refresh started before a newer input revision cannot overwrite the newer snapshot. Measure cold computation, warm reads, response and database bytes, weather archive requests, and forecast request counts.

## Delivery gates

- [ ] Verify Oakridge calculation parity on marked Dev. The worktree's `cmd/next-app/.env.dev` passed the Dev marker check on 2026-11-29. A read-only archive query found 675 complete day records from 2025-01-23 through 2026-11-28 and one open record for 2026-11-29. Archive status establishes the available date range. Verify tariff, weather, and component-install coverage before interpreting yearly or lifetime results.
- [ ] Add the Solar Health panel to Solar System and scenario/Payback results to Bill and Solar System. Reuse the System Costs route where cost editing is needed.
- [ ] Once parity is established, use authenticated snapshots in iOS, retaining the last usable account/site result and its original timestamp across offline launch. Keep demo fixture-only. Trace the remaining history callers before deleting Savings or Health fetches. Keep automatic solar forecast on device.
- [ ] Verify web lint, typecheck, tests and build. Verify iOS lint, core and app tests, and Periphery. Update the feature READMEs and TODO.md as implementation lands.


## Oakridge matched-input replay

Both runtimes received the same archive-derived JSON, frozen at
2026-11-29 22:10:14 UTC. The Dev marker passed. The site uses America/Chicago
and billing day 11. The archive returned 676 rows, including the open current
day. The timeline returned five actual periods and nine fixed comparison
periods. Repricing was idle. Both System Costs entries had install dates.

| Lifetime scenario | Site rate plan | Fixed comparison plan |
| --- | ---: | ---: |
| No Solar | $4,985.28 | $5,099.07 |
| Solar only | $514.63 | $947.29 |
| Solar + Powerwall | $524.14 | $1,042.73 |

Native and Wasm matched all six lifetime totals, 676 counted days, zero
estimated days and no reported gaps. Both projected March 2036 for Solar and
October 2054 for Powerwall with 3% typical rate growth, 0.5% typical yearly
solar decline and 3% Powerwall fade. With the Solar Health aging result
included, the calculator capped yearly solar decline at 2%. The full cycle,
year, lifetime, and Payback responses matched, including break-even months
of September 2036 for Solar, October 2054 for Powerwall and April 2038
combined. The shared fixture exercises the insufficient-history Payback
caveat.

Solar Health used the shared manual layout and detected geometry, 194,586
archive samples and one ERA5 archive request covering 2025-01-23 through
2026-11-22. The response supplied 321 rain and 83 snow days. Both runtimes
returned a 97.69% non-provisional score across five compared months, 14
classified findings (11 met the display threshold), and the same yearly
trend within 1e-10 relative or absolute tolerance. The annual factors were
1.07050 over 48 clear days in 2025 and 1.06931 over 43 clear days in 2026.
Initial aging was -2.52% per year. The probe made zero forecast requests.

| Local measurement | Savings and Payback | Solar Health |
| --- | ---: | ---: |
| Input preparation including database reads | 2.24 s | 1.32 s |
| Cold Wasm call | 0.90 s | 4.15 s |
| Repeat Wasm computation in the same process | 0.74 s | 3.50 s |
| JSON sent to Wasm | 3,207,040 bytes | 2,691,970 bytes |
| Result JSON | 1,817 bytes | 5,462 bytes |

The compressed row payloads totalled 1,350,361 Postgres bytes per full archive
read and zero object archive bytes. This excludes row metadata, tariffs and
protocol overhead. Solar input preparation includes approximately 0.58 seconds
in the weather assembly step. Repeat computation measures the warm reactor only.
A cached API read and web request timing require the snapshot service.

These were matched server inputs. A phone's local history coverage, unsynced
layouts, and accumulated weather cache can differ. Verify production input
assembly and pending repricing behavior before the iOS cutover.


## Oakridge snapshot probe

The worktree ran the snapshot worker on verified Oakridge Dev in a rolled-back
transaction using a temporary snapshot table. The 676 archived days produced
a 7,502-byte snapshot. Cold refresh took 9.99 seconds and the warm repository
read plus demand check took 116 ms. The warm path transferred the compact
result and did not scan history or request weather. The cold path fetched one
ERA5 archive range through 2026-11-22 and made zero forecast requests. The last
measured full archive payload was approximately 1.35 MB before request,
row and protocol overhead. The unchanged revision preserved the original
computation timestamp, and the stale lease could not write.

A disposable Postgres migration check verified RLS and service-role grants.
The hosted cron is verified in Prod (see `TODO.md`, Server Solar Health, 2026-12-04).
Vercel warm route timing and scheduling lag under concurrent site demand still need
verification; Oakridge is the only site with a snapshot so far.
