# Modular API & Holistic `SiteStore` Design

**Date:** 2026-12-02
**Status:** Phases 1–5 merged; Phase 6 (sunset `/api/site/[id]/live`) in a draft PR gated on iOS rollout
**Scope:** Next.js API routes & Web client (`cmd/next-app`), `PWUsageCore`, iOS app, and iOS Widgets (`cmd/ios-app`)

---

## 1. Motivation

Today, loading the default views across Web, iOS, and iOS Widgets relies on a mix of clean modular endpoints (`/days`, `/tariffs`, `/bill-summary`, `/solar-system`, `/load-planning-context`) alongside one heavily overloaded legacy route: `GET /api/site/[id]/live`.

`live/route.ts` currently serves four bespoke contracts behind `?view=`:
- `?view=power` — live Tesla watts + SoC only (iOS 60s foreground poll).
- `?view=card` — cached watts + SoC + `currentTariff` (Web `/products` cards).
- Default (no `view`) — watts + SoC + `currentTariff` + `loadHeadroom` + 15-minute sparklines (Web `HeaderLiveStats` / `SiteLiveStats`).
- `?view=mobile` — watts + SoC + **today's Tesla history import orchestration** + today's kWh totals + `todayCost` + `activeTariff` + `activeLoadTiming` (iOS `DashboardCoordinator` + `TodayEnergyWidgetRefresh`).

This creates overlapping reads and complex client reconciliation:
- `live?view=mobile` reads today's 5-minute data on the server to compute totals and `todayCost`, while iOS *also* fetches `GET /api/site/[id]/days` for today's 5-minute chart, 14-day solar tuning, and Savings.
- `live?view=mobile` computes `activeLoadTiming` (reading the prior billing cycle rollup), while `GET /api/site/[id]/bill-summary?outlook=1` computes full `loadTiming` + cycle totals + outlook.
- `DashboardCoordinator+Refresh.swift` carries ~370 lines of state-machine glue to reconcile `power`, `live`, `bill`, and `todayFlowDay` generations.
- On Web, `/site/[id]` has no shared layout store: switching between Bill, Smart Shift, History, and `/site/[id]/live` re-runs overlapping server reads from scratch.

**Target architecture:** Replace bespoke dashboard endpoints with a small set of orthogonal, cacheable API primitives, and put a holistic **`SiteStore`** on both iOS (shared with Widgets via App Group) and Web (hydrated from SSR + backed by Vercel Data Cache). The store owns keeping `today` and `power` current; nearly all derived UI state is computed locally via `PWUsageCore`.

---

## 2. Load-Bearing Guardrails

Every phase must preserve the invariants documented in [`DesignDecisions.md`](../../DesignDecisions.md):

1. **Cross-instance DB claims stay on the server (§1).** `acquireImportLock` (`refreshTodayData`) and `claimLiveRefresh` (`refreshLiveStatus`) remain the single-writer guards for billable/rate-limited Tesla Fleet calls.
2. **Month-so-far billing stays server-authoritative (§2, §6).** Historical append-only tariff versions and seasonal-spanning balance netting are resolved on the server via `/bill-summary`. Clients do not try to reconstruct multi-week cycle bills from `today` + `current tariff`.
3. **Auth before cache.** Every route and SSR loader calls `verifySiteAccess(siteId)` *before* reading any Vercel Data Cache entry.
4. **No Data Cache for multi-month R2 history.** Direct R2 ranged GET + brotli decode stays as-is; Vercel Data Cache is only for small, frequently-re-read metadata and rollups.
5. **On-device Open-Meteo on iOS.** iOS continues computing solar forecasts on-device using `SolarHistoryStore`'s 14-day actuals so Open-Meteo rate limits scale across user devices rather than concentrating on the server. Web keeps `solar-forecast-service.ts`.
6. **Backward compatibility for shipped iOS builds.** `GET /api/site/[id]/live?view=mobile` remains operational until shipped iOS versions that depend on it are retired (via `AppUpdateRequirement` / minimum version floor). Phase 6 deletes it, and merges only once that holds.

---

## 3. Target Modular API Surface

| Endpoint | Mutability / Cadence | Cache / Validation | Purpose |
| --- | --- | --- | --- |
| `GET /api/site/[id]/power` | Ephemeral (60s while visible) | `no-store`; server `refreshLiveStatus` | Instantaneous watts (`solar`, `load`, `battery`, `grid`) + `stateOfCharge` + source timestamps. Zero DB history reads. Replaces `live?view=power` and `live?view=card`. |
| `POST /api/site/[id]/days/today/refresh` | Open day (5–30m auto, or manual pull) | Body `knownEtag` → `200 { unchanged: true }` + `X-PWUsage-History-Refresh` | Explicit, lease-guarded Tesla refresh for today in the site's timezone. Runs `refreshTodayData`, returns `200 { unchanged: true, day: null }` if unchanged (skipping payload reads) or `200 { unchanged: false, day }` (`SiteDayRecord`). |
| `GET /api/site/[id]/days` | Past days immutable; today mutable | Existing ETag / `304` & `changedSince` | Read-only 5-minute day records (used for initial sync, 14-day solar actuals, history, Savings). |
| `POST /api/site/[id]/days` | Ad-hoc historical backfill | Existing `planMissingWindows` budget | Unchanged: idempotent gap-filling of completed past days `[from, from + days)`. |
| `GET /api/site/[id]/bill-summary` | Changes when cycle days or tariffs change | Existing scalar `knownRevision` → `304` | Authoritative cycle-to-date TOU totals, estimated cost, outlook, load timing, reattribution status. |
| `GET /api/site/[id]/tariffs` | Rarely changes | Existing ETag / `304` + Vercel Data Cache | Full tariff timeline (current + historical periods). |
| `GET /api/site/[id]/solar-system` | Rarely changes | Existing ETag / `304` + Vercel Data Cache | Home location + detected/manual solar layout. |
| `GET /api/site/[id]/load-planning-context` | Daily (24h TTL) | Existing `unstable_cache` | Typical 24h household load pattern for Smart Shift & Bill outlook. |

*(Feature-specific endpoints — `/battery-hold`, `/jobs`, `/trmnl-devices`, etc. — are already modular and stay untouched.)*

### Contract for `POST /api/site/[id]/days/today/refresh`

Why a dedicated endpoint instead of overloading `POST /api/site/[id]/days`:
- `POST /days` is designed around `planMissingWindows` for closed days (`status: complete | partial | busy` loop).
- Today is an open day with sample-timing latching (`nextSampleDueAt`), manual-pull vs. 5-minute stale retry semantics, short 8–10s I/O deadlines, and conditional `304` responses.
- The server resolves "today" in the site's timezone — clients never risk midnight/DST date-string mismatches.

**Request:**
- Body: `{ force?: boolean, checkOnly?: boolean, knownEtag?: string }`
  - `force: true` — user pull-to-refresh (bypasses `nextSampleDueAt`, subject to cooldown & import lease).
  - `checkOnly: true` — read-only follow-up while another import holds the lease (replaces `historyCheck=1`).
  - `knownEtag` — application-level day revision from the prior response; if it still matches today's scalar metadata after refresh, skips reading and returning the day payload (avoiding non-standard `If-None-Match`/`304` on `POST` per RFC 9110 §13.1.2).
  - Default (`{}`) — automatic stale check (imports only if today is missing or older than stale threshold, subject to 5-minute retry interval).

**Response:**
- Header (always): `X-PWUsage-History-Refresh: changed | current | awaiting-data | overdue | pending | throttled | failed`
- `200 OK` with `{ version: 1, timeZone, status, unchanged: true, day: null, etag }` when `knownEtag` matches today's metadata (zero payload DB reads).
- `200 OK` with `{ version: 1, timeZone, status, unchanged: false, day: SiteDayRecord | null, etag }` when changed or no `knownEtag` matched.
- `409 TESLA_CONNECTION_REQUIRED` when Tesla reauth is needed (preserving stored data on the client).

---

## 4. What Gets Derived Locally (`PWUsageCore`)

Once the store holds the primitives (`tariffs`, `today` 5-min `SiteDayRecord`, `power`, `billSummary`, `solarForecast`, `householdPattern`), all of the following are pure local projections:

| Derived View Data | Inputs | Notes |
| --- | --- | --- |
| **Today totals** (`homeKwh`, `solarKwh`, `gridNetKwh`, `batteryNetKwh`, `todayComplete`) | `today` `SiteDayRecord` | Summed from the 5-min Wh arrays. |
| **Today's Cost** (`netCost`, `importCharges`, `exportCredits`) | `today` `SiteDayRecord` + `tariffs` | Netted per TOU period using the same billing math as `BillPricing`. |
| **Sparklines & Day Chart** | `today` `SiteDayRecord` (+ yesterday's tail for rolling 24h on Web) | Used by iOS Home tiles, iOS Widgets, iOS Day screen, and Web `HeaderLiveStats`. |
| **Active Tariff & Day Rate Bands** | `tariffs` + local clock | Advances automatically across TOU period boundaries with zero network calls. |
| **Active Load Timing / Headroom** | `billSummary` + `today` + `tariffs` + local clock | Eliminates duplicate computation in `live?view=mobile` and default `live`. |
| **Bill Outlook & Smart Shift** | `billSummary` + `solarForecast` + `householdPattern` + `tariffs` | Already computed in `PWUsageCore` on iOS and via `PWUsageCore` WASM on Web. |

---

## 5. Holistic `SiteStore` Architecture

### 5.1 iOS App & Shared App Group Store

A single `@MainActor` `SiteStore` per selected site owns:
1. **Persisted App Group cache** (shared between the main app and `PWUsageWidgets`):
   - Selected site metadata (`id`, `name`, `timezone`, `billingDay`, `currency`)
   - Cached `SiteTariffsTimelineResponse` + ETag
   - Latest `today` `SiteDayRecord` + ETag
   - Latest `MobileLivePowerResponse` (watts + SoC + timestamp)
   - Latest `MobileBillResponse` + revision
2. **Live & History lifecycle (single owner):**
   - `power` polls `GET /api/site/[id]/power` every 60s while a live surface is visible.
   - `today` refreshes via `POST /api/site/[id]/days/today/refresh` (30m cadence, foreground return if stale, or manual pull), updating `SolarHistoryStore` and the App Group cache in one write.
   - Whenever `today`'s ETag advances (or `tariffs` / `billingDay` changes), `SiteStore` revalidates `GET /api/site/[id]/bill-summary?outlook=1` with `knownRevision`.
   - `SolarHistoryStore` maintains the rolling 14-day window via `GET /api/site/[id]/days?changedSince=` for on-device Open-Meteo tuning, Day charts, and Savings.
3. **Widgets (`TodayEnergyWidgetRefresh`):**
   - All widget families (Small, Medium, Large) read cached site + `tariffs` from the App Group container, refresh `today` (via `POST /days/today/refresh` with `If-None-Match`) and optionally `/power` for fresh SoC, write back to the App Group, and derive totals, **Today's Cost**, and **sparklines** directly in `PWUsageCore`.

### 5.2 Web `SiteStore` + Vercel Data Cache

**Server side (fighting cold starts across serverless instances):**
Use Next.js `unstable_cache` + `revalidateTag` (matching the existing pattern in `household-pattern-service.ts` and `solar-actuals.ts`):
- **Site + current tariff timeline** (`site-config:${siteId}`): replaces `SiteRepo`'s in-process memory cache so cold serverless instances don't repeat site + tariff queries. Invalidated on tariff save, selection commit, billing-day update, site settings edit, or solar layout edit.
- **Prior-days cycle rollup** (`cycle-rollup:${siteId}:${cycleStart}:${siteMidnight}`): replaces `cycle-rollup-cache.ts`'s in-process `Map`. Invalidated on tariff re-attribution, gap heal, or historical day write; naturally rolls over at site-local midnight.
- **Keep uncached:** `verifySiteAccess`, `/power` (`refreshLiveStatus`), `today` day record (single ~2–3 KB row, ETag-guarded), and multi-month R2 reads.

**Client side (`/site/[id]/layout.tsx`):**
- Add a `SiteStoreProvider` in `cmd/next-app/src/app/site/[id]/layout.tsx` hydrated from SSR initial data (fast first paint, zero client waterfall).
- The client `SiteStore` holds `config/tariffs`, `power`, `today`, `billSummary`, and `solarForecast`:
  - Polls `GET /api/site/[id]/power` every 60s while visible.
  - Refreshes `today` via `POST /api/site/[id]/days/today/refresh` (replacing `DataSyncer`'s current refresh trigger for today).
  - Feeds `HeaderLiveStats`, `LiveDetailView`, `EstimatedBillView`, and `SmartShiftView` from one shared state, eliminating redundant refetches on tab switches.

---

## 6. Phased Rollout Plan

Each phase ships independently, keeps production green, and can be verified before starting the next.

### Phase 1: Modular Server Endpoints & Vercel Data Cache
**Goal:** Stand up the new server primitives and cross-instance caching without breaking any existing Web or iOS client.
- Add `GET /api/site/[id]/power` (extracting `powerResponse` from `live/route.ts`, supporting both forced foreground reads and optional cached mode for Web cards).
- Add `POST /api/site/[id]/days/today/refresh` wrapping `refreshTodayData` + `dayRecordsEtag` + `If-None-Match` (`304`) + `X-PWUsage-History-Refresh`.
- Back `SiteRepo` site/tariff reads and `cycle-rollup-cache.ts` with `unstable_cache` + `revalidateTag`, wiring tag invalidation into all tariff/site/day-write paths.
- Keep `GET /api/site/[id]/live` (all views) untouched.
- **Verification:** Vitest route & cache-invalidation tests, `scripts/test-mobile-route-egress.sh` extended to measure `/power` and `/days/today/refresh` (200 vs 304 Postgres bytes), `npm run lint && npm run typecheck && npm test -- --run && npm run build`.

### Phase 2: `PWUsageCore` Local Projections
**Goal:** Build and test the pure derivation layer once so iOS app, iOS Widgets, and Web share identical math.
- Add pure calculators in `PWUsageCore` (`DayChart` / `BillPricing` / `LoadTiming`):
  - `TodayEnergySummary.from(day: SiteDayRecord)` → `homeKwh`, `solarKwh`, `gridNetKwh`, `batteryNetKwh`, `todayComplete`, `energyDataThrough`.
  - `TodayCostCalculator.cost(day: SiteDayRecord, timeline: SiteTariffsTimelineResponse, currency: String)` → `TodayEnergyCost` (verified for parity against server `EnergyRepo.getUsageByTOU` / `priceBillUsage`).
  - `ActiveLoadTiming` derivation from `MobileBillResponse` + `today` + `SiteTariffsTimelineResponse` + `now`.
  - Sparkline builder from `SiteDayRecord` usable by both the app and widgets.
- **Verification:** `./cmd/ios-app/run-core-tests.sh` with golden parity fixtures comparing server-computed `todayCost` / `todayTotals` / `activeLoadTiming` against `PWUsageCore` outputs (including DST days, partial days, and mid-day TOU transitions).

### Phase 3: iOS App `SiteStore` Migration
**Goal:** Simplify `DashboardCoordinator` and stop calling `live?view=mobile` from the iOS app.
- Introduce `SiteStore` (persisted to the App Group container) owning `config/tariffs`, `power`, `today` (synced into `SolarHistoryStore`), `bill`, and `forecast` inputs.
- Switch iOS networking to `GET /api/site/[id]/power` and `POST /api/site/[id]/days/today/refresh` (with `If-None-Match` `304` handling and pending-import follow-up via `checkOnly: true`).
- Drive Home tiles, Today's Cost, Active Tariff, Day screen, Bill, and Smart Shift from `SiteStore` projections; remove the duplicate `live.sources.energyDataThrough` vs `bill.sources.energyDataThrough` reconciliation glue.
- **Verification:** `./cmd/ios-app/lint.sh`, `./cmd/ios-app/run-core-tests.sh`, `./cmd/ios-app/run-tests.sh`, plus live device check against beta (`pwusagebeta.fm.rodeo`) for cold launch, warm return, pull-to-refresh, midnight rollover, and offline cache.

### Phase 4: iOS Widgets Shared App Group `SiteStore`
**Goal:** Unify widgets onto the same App Group store and modular endpoints; unlock sparklines on widgets.
- Update `TodayEnergyWidgetRefresh` to read the selected site + cached `tariffs` from the shared App Group `SiteStore`, refresh via `POST /api/site/[id]/days/today/refresh` (with `If-None-Match`) + `GET /api/site/[id]/power`, and derive `TodayEnergySnapshot` + sparklines via `PWUsageCore`.
- Handle the cold-widget edge case (if cached `tariffs` is missing, fall back gracefully to showing totals without cost until the app or a single `/tariffs` fetch populates it).
- **Verification:** Widget tests (`TodayEnergyWidgetTests`), memory/timeout sanity check in simulator/device, confirm zero `live?view=mobile` calls from the new iOS build in Axiom.

### Phase 5: Web `SiteStore` & `/api/site/[id]/live` Sunset
**Goal:** Unify Web onto the same modular API and delete the legacy kitchen-sink route.
- Add `cmd/next-app/src/app/site/[id]/layout.tsx` with `SiteStoreProvider` hydrated from SSR.
- Migrate `HeaderLiveStats`, `SiteLiveStats`, `DashboardCards`, and `DataSyncer` to `/power` and `/days/today/refresh` + `SiteStore`.
- Remove Web's default and `view=card` branches from `live/route.ts` immediately.
- **Verification:** Full Web verification (`lint`, `typecheck`, `test`, `build`), Axiom latency/egress comparison (before vs. after cold-start DB query counts and bytes), and update `DesignDecisions.md` + folder `README.md` files.

### Phase 6: Sunset `/api/site/[id]/live`
**Goal:** Delete the legacy route and every helper only it used, once no shipped iOS build calls it.
- **Rollout gate (before merge):** the iOS build with Phases 3–4 has shipped, and Axiom shows zero `/api/site/[id]/live` requests (`view=mobile` / `view=power`) — or `MIN_IOS_APP_VERSION` is bumped past the last build that called it. After merge, any build that still calls it gets `404`.
- Delete `live/route.ts` and its tests, `mobile-load-timing.ts`, the bucketed/SoC-fallback history reads (`EnergyRepo.getBucketedEnergyData`, `getLatestBatterySoc` and their reader/store implementations) and `todayNetExportByPeriod`.
- Trim `mobile-dashboard-contract.ts` to the live power contract (`MobileLivePowerContract`), `MobileHistoryRefreshStatus` and the bill-summary types; trim `MobileLiveContract.swift` to match (`MobileLivePowerResponse`, `MobileHistoryRefreshStatus`, `ActiveLoadTiming`, `Period`).
- Remove iOS `fetchLive`, the unused `DashboardCache` and the demo `live` fixture.
- Move the egress trace (`scripts/test-mobile-route-egress.sh`) to `/power` and `/days/today/refresh`.
- **Verification:** `lint`, `typecheck`, `test`, `build`, the local egress trace, and `./cmd/ios-app/lint.sh`, `run-core-tests.sh`, `run-tests.sh`.

---

## 7. Measuring Success

Track these in Axiom and `scripts/test-mobile-route-egress.sh` across the rollout:
- **Cold-start latency & DB queries** on `/site/[id]`, `/api/site/[id]/bill-summary`, and `/api/site/[id]/days/today/refresh` (expected drop from Vercel Data Cache on site/tariffs + prior-cycle rollup).
- **304 hit rate** on `/days/today/refresh`, `/bill-summary`, and `/tariffs` (unchanged foreground wakes should transfer near-zero DB payload bytes).
- **Client request count on iOS launch** — no duplicate reads of today's 5-minute data or cycle rollups.
- **Contract surface** — `live/route.ts` (494 lines, 4 bespoke views) retired completely in Phase 6.
