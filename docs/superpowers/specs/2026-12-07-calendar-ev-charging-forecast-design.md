# Calendar-driven EV charging forecast — design

Status: Phase 1 landed (PR #571); Phases 2–4 active · Server (`cmd/next-app`) + iOS (`cmd/ios-app`) + shared core (`PWUsageCore`) · 2026-12-07

## Why

Smart Shift already helps homeowners pick the cheapest time to charge an EV, and server-synced EV
jobs (`kind: 'car'`) already hold each car's battery size, charging level, current charge, and
target charge. What is missing is **ahead-of-time demand**:

- Homeowners still guess *how much* to charge and *whether they can wait* for a cheaper window
  (like weekend Off-Peak or a sunny midday bank) before a busy driving week.
- Bill Outlook projects the cycle-end bill from historical household usage, without knowing about a
  heavy driving stretch coming up later in the week.
- Multi-car households often share a single family calendar, so trips need a lightweight way to map
  to the right car without maintaining separate calendars.

Connecting an iCal (`.ics`) calendar to PWUsage's existing EV jobs closes that loop: forecast
upcoming driving kWh, estimate each car's battery trajectory across its **next 2 charges**, show
the bill impact on the **Bill** tab, and surface **when to charge** on **Smart Shift** (and via
timely push notifications).

## Goals

1. **Plan the next 2 charges per EV.** Tell the owner when and roughly how much to charge for their
   next two charging sessions—including when pre-charging bigger in a cheaper window (e.g., Sunday
   Off-Peak) beats two separate charges.
2. **Holistic bill awareness.** Reflect scheduled driving kWh in **Bill Outlook** on the Bill tab
   so homeowners see how upcoming trips affect their projected billing cycle (export cushion vs.
   import gap).
3. **Cross-platform parity.** Run `.ics` ingestion, geocoding, and driving routing on the server so
   iOS, web, widgets, and push notifications share one forecast.
4. **Multi-car shared calendars via `#tag`.** Support `#tag` matching (e.g., `#ioniq5`) in event
   titles or descriptions to attribute trips to a specific EV job, with per-car daily trip chaining.
5. **Estimated SoC without vehicle telemetry in v1.** Track an estimated state of charge using each
   EV job's battery size, last charge anchor (detected home charge or manual quick-edit), and
   completed calendar drives so push notifications can fire in v1.
6. **Clean v2 telemetry seam.** Design SoC storage so v2 live telemetry—especially **WiCAN Pro**
   outbound HTTPS webhooks, Home Assistant, iOS Shortcuts, or opt-in Tesla Vehicle Fleet API—drops
   in without reworking the planner or UI.

## Non-goals (v1)

- Live vehicle SoC polling (Tesla `vehicle_device_data`, OBD2/WiCAN Pro, Enode, Smartcar, ABRP).
  Deferred to v2; only the storage seam is designed here.
- Controlling the car charger or starting/stopping charging automatically.
- Native iOS `EventKit` calendar access. v1 uses subscribed `.ics` URLs; `EventKit` can plug in
  later as an alternate calendar source.
- Public fast-charging / road-trip route planning (e.g., ABRP-style en-route Supercharger stops).
  Trips beyond a home-charging driving radius are excluded by default.
- Weather/temperature efficiency adjustments. (Open-Meteo temperatures are already fetched for
  solar forecasts and can be layered in later.)

## Anti-goals

- Breaking the fast manual Smart Shift workflow (`Model Y · 30% → 80%`). Calendar forecasting is
  additive; manual quick-edit always works and acts as an immediate SoC anchor.
- Relying on unofficial/scraped routing endpoints (such as Waze's web routing endpoint) from a
  hosted multi-user backend.
- Storing raw calendar event descriptions, attendees, or unencrypted `.ics` URLs in the database.
- False precision. Every driving distance, kWh figure, and estimated SoC is presented as an estimate
  ("about 18 kWh", "est. 45%") following [`docs/voice-and-terms.md`](../../voice-and-terms.md).

## Key decisions

- **Routing provider: Apple Maps Server API (DPLA Attachment 6).** Official server-to-server
  geocoding (`/v1/geocode`) and driving ETAs (`/v1/etas`), authenticated via a signed JWT (same
  pattern as APNs) and included in the existing Apple Developer membership (up to 25,000 service
  calls/day shared pool, no per-request billing). Waze has no public REST routing API.
  - **§2.2:** No secondary or derived map database.
  - **§2.4:** No Map Data shown without the matching Apple map — per-trip miles/kWh appear **only**
    next to a MapKit (iOS) or MapKit JS (web) map (a map of the day's planned stops is in scope).
    Headless surfaces (Bill Outlook, TRMNL, MCP, notifications) receive **per-charge or per-day
    totals only** (kWh, charge window, savings — no per-trip distances, addresses, or coordinates).
  - **§2.5:** Storage is strictly temporary, for performance, then deleted — `SiteCalendarTripForecast`
    holds only the rolling 10-day forecast; when a trip ends, its kWh is folded into
    `VehicleSocSnapshot` and the trip row is deleted in the same sync transaction.
- **On-demand compute, no forecast cron.** Calendar sync runs on demand via `syncSiteCalendars`
  (passing `{ force: true }` when a car's driving settings change). Proactive nudges use **iOS
  local notifications** scheduled from the planned charge window rather than a server push cron.
- **Attach vehicle driving settings to existing EV jobs (`kind: 'car'`).** Avoid a parallel
  "Vehicle" model that duplicates battery capacity, charging level, and charge percentages already
  stored in `SiteLoadProfile` / `SmartShiftCarSettingsDTO`.
- **Horizon: next 2 charges (up to a 10-day calendar lookahead).** Look ahead up to 10 days to
  capture upcoming weekday/weekend rate transitions, then plan the next 2 charge sessions.
- **Surfaces:**
  - **Smart Shift** owns the charging decision (next 2 charges, best start windows, estimated
    savings, and per-day trip list paired with a MapKit / MapKit JS map of planned stops + exclude
    toggles).
  - **Bill tab (Bill Outlook)** shows the projected bill impact of those scheduled charging
    sessions (per-charge / per-day totals only).
  - **iOS Local Notifications** nudge before the optimal charging window when upcoming trips will
    push estimated SoC below the vehicle's comfort floor.

## Architecture & data model

### 1. EV job extensions (`SmartShiftCarSettingsDTO`)

Extend `carSettings` on existing `kind: 'car'` jobs with optional driving-forecast fields:

| Field | Type | Default / Notes |
| --- | --- | --- |
| `efficiencyMiPerKwh` | `number \| null` | Stored canonically in mi/kWh; UI supports `mi/kWh`, `Wh/mi`, `km/kWh`, and `kWh/100km` with presets (Sedan ~3.8, Crossover ~3.3, SUV/Truck ~2.3). |
| `chargingEfficiency` | `number` | Default `0.90` (10% wall-to-battery Level 2 loss) so forecasted kWh matches meter/Powerwall draw. |
| `calendarTags` | `string[]` | Normalized lowercase tags without `#` (e.g., `["ioniq5", "ionic5"]`) for matching shared calendar events. |
| `isDefaultCalendarCar` | `boolean` | Receives untagged driving events when the site calendar is not set to tagged-only mode. |
| `comfortFloorPct` | `number` | Default `20` (5% steps). Triggers a charge plan / nudge before estimated SoC dips below this floor. |
| `dailyBaselineMiles` | `number` | Default `0` (optional 5–15 mi/day) to account for unscheduled errands between calendar trips. |

### 2. Calendar subscriptions (per site)

New table `SiteCalendarSubscription`:

- `id`, `siteId`, `label` (e.g., "Family Calendar")
- `encryptedUrl` (AES-GCM encrypted at rest using the same key management as Tesla tokens)
- `taggedOnly` (`boolean`, default `false` — when `true`, only events containing a known `#tag` are
  counted)
- `maxRoundTripMiles` (`number`, default `300` — ignores flights/out-of-state events)
- `lastFetchedAt`, `lastStatus`, `etag` / `lastModified` (for conditional `GET`)
- `createdAt`, `updatedAt`

### 3. Minimal trip forecast cache & overrides

New table `SiteCalendarTripForecast` (per site, short-lived, refreshed on calendar sync):

- `id`, `siteId`, `subscriptionId`, `vehicleJobId`
- `eventUidHash` (SHA-256 of `UID` + recurrence instance start, so raw UIDs aren't leaked)
- `date` (site-local `YYYY-MM-DD`), `startAt`, `endAt`
- `displayTitle` (truncated summary, e.g., ≤ 60 chars, shown only to authorized site members)
- `distanceMiles`, `estimatedWallKwh`
- `chainedFromPrevious` (`boolean`)
- `excluded` (`boolean`, user override to skip a trip)

Plus a small `SiteIgnoredLocation` table (`siteId`, `normalizedLocationHash`, `label`) so a user
can permanently ignore recurring non-driving locations ("Office" when carpooling, "Zoom Room").

### 4. Vehicle SoC state (v1 estimated + v2 telemetry seam)

New table `VehicleSocSnapshot`:

- `vehicleJobId`, `siteId`
- `socPct` (`number`, 0–100)
- `source` (`'manual' | 'detected_charge' | 'estimated_drift' | 'wican_webhook' | 'tesla_vehicle' | 'other_webhook'`)
- `confidence` (`'measured' | 'anchored' | 'estimated'`)
- `recordedAt` (`timestamptz`)

Both v1 (estimated drift from an anchor) and v2 (measured telemetry) write/read through the same
`getVehicleCurrentSoc(vehicleJobId)` interface.

## Calendar & routing pipeline

Runs server-side **on demand** via `syncSiteCalendars(siteId, deps, { force })` (no scheduled
server cron; conditional-GET validators skip unchanged calendars within the same site-local day,
and `{ force: true }` re-plans immediately when a car's driving settings change).

1. **Fetch `.ics` safely:**
   - Require `https://` (or rewrite `webcal://` → `https://`).
   - Block private/link-local/loopback IP ranges (SSRF guard), disallow redirects to private IPs,
     enforce response timeout (8 s) and max payload size (e.g., 2 MB).
   - Send `If-None-Match` / `If-Modified-Since` to avoid re-parsing unchanged calendars.
2. **Parse & expand events (10-day window):**
   - Expand `RRULE` / `EXDATE` strictly within `[today - 1 day, today + 10 days]` in the site's
     timezone (bounded iteration cap against malformed recurrences).
   - Filter out:
     - Events with empty `LOCATION`
     - Virtual meeting locations (`zoom.us`, `meet.google.com`, `teams.microsoft.com`, `webex`,
       "Phone", "Online", "WFH")
     - `PARTSTAT=DECLINED` and `TRANSP=TRANSPARENT`
     - All-day events (excluded by default; optionally surfaced as ignored)
     - User-ignored locations (`SiteIgnoredLocation`)
3. **Assign to vehicle (`#tag` matching):**
   - Extract `#([a-z0-9_-]+)` tokens (case-insensitive) from `SUMMARY` and `DESCRIPTION`.
   - Match against `calendarTags` on the site's `kind: 'car'` jobs.
   - If unmatched: assign to the job with `isDefaultCalendarCar = true` (unless `taggedOnly` is
     enabled, in which case skip).
4. **Per-car daily trip chaining:**
   - Start each day at the site's home coordinates (already stored by server solar setup).
   - Sort that car's events chronologically.
   - Between Event A and Event B on the same day:
     - Chain directly (`A → B`) if the gap is `< 90 minutes` *or* shorter than the round-trip drive
       `A → Home → B`.
     - Otherwise route `A → Home` then `Home → B`.
   - Route the last event of the day back to `Home`.
   - Drop any leg/trip exceeding `maxRoundTripMiles` (flag it in the collapsible trip list as
     "Skipped · over driving limit" so the user can see why it wasn't counted).
5. **Geocode & route via Apple Maps Server API:**
   - Resolve `LOCATION` with `/v1/geocode` (biased near the site's home coordinates so short names
     like "Costco" or "YMCA" resolve locally).
   - Compute road distance via `/v1/directions` (or `/v1/etas` for single-leg distance/duration).
   - **No persistent map-data cache:** Do **not** store geocoded coordinates, place payloads, or
     route geometries in the database (to stay compliant with Apple's Attachment 6 terms). Keep them
     strictly transient in memory during calendar sync; rely on `.ics` `ETag` / `If-Modified-Since`
     so unchanged calendars make 0 Apple Maps calls.
   - Convert total distance to grid/wall kWh:
     `wallKwh = (distanceMiles / efficiencyMiPerKwh) / chargingEfficiency`.

## Estimated SoC & Next-2-Charges planner

### Estimated SoC (v1)

Starting from the most recent anchor (`manual` quick-edit or user-confirmed charge):

1. **Manual quick-edit anchor:** Any drag of the existing Smart Shift quick-edit charge slider
   immediately writes a fresh `manual` anchor (`confidence: 'anchored'`), resetting drift.
2. **Charge confirmation prompt:** When PWUsage's energy pipeline detects a completed EV-scale home
   load, do **not** silently overwrite SoC in v1. Instead, surface a lightweight 1-tap confirmation
   (e.g., *"Detected a ~34 kWh charge — update Ioniq 5 to 80%?"*) so multi-car homes and non-EV
   heavy loads never mis-anchor a car.
3. **Drive deduction & pruning (DPLA Attachment 6 §2.5):** During sync, when a planned trip has
   ended, fold its estimated battery kWh into the car's `VehicleSocSnapshot` estimate and delete
   the finished trip row in the same sync transaction so `SiteCalendarTripForecast` holds only the
   rolling 10-day forecast. Also deduct `dailyBaselineMiles` prorated per day.

### Next-2-Charges optimizer

For each EV job, walk the next 10 days of estimated daily driving kWh alongside Smart Shift's
rate-period + solar-bank forecast:

1. **Find charge deadlines:** Identify the first day `D1` where cumulative driving from current
   estimated SoC would cross below `comfortFloorPct` (and the next deadline `D2` after a Charge 1
   top-up to `target` %).
2. **Evaluate candidate windows before `D1`:** Score each available Smart Shift charging window
   between *now* and `D1` using the existing Smart Shift cost/bank model.
3. **Compare "1 big charge vs. 2 smaller charges":**
   - If charging up to `target` % in a cheap window before `D1` (e.g., Sunday Off-Peak or a high
     solar-bank afternoon) covers both `D1` and `D2` more cheaply than charging twice across a
     pricier mid-week period, recommend the single larger charge and note the avoided mid-week
     charge.
   - Otherwise, output **Charge 1** (actionable now/soon) and **Charge 2** (upcoming lookahead).
4. **Savings comparison:** Compare the recommended window against a baseline "charge the night
   before / right before the trip" window so the benefit is concrete and honest.

## Surfaces

### 1. Smart Shift tab (the decision)

- Under an EV job card (when a calendar is connected), show a compact **Upcoming Driving** summary:
  - **Charge 1:** *"Charge about 22 kWh tonight at 8 PM (Off-Peak) to cover Mon–Tue drives · Save
    about $2.40"*
  - **Charge 2:** *"Next charge planned Wed night (~28 kWh) before Thursday's appointments"* (or
    *"Charging to 80% Sunday covers through Thursday"*).
  - **Estimated battery line:** *"Ioniq 5 · est. 45% → 80%"* with the existing 1-tap quick-edit
    sheet to correct the percentage anytime.
- Expandable **Upcoming Trips** list (paired with a **MapKit** view on iOS / **MapKit JS** view on
  web showing the day's planned stops, per DPLA Attachment 6 §2.4):
  - Day, short title, estimated miles, estimated kWh, and a toggle to exclude a trip or ignore its
    location.
  - Headless surfaces (Bill Outlook, TRMNL, MCP, notifications) never expose per-trip distances,
    addresses, or coordinates — only per-charge or per-day totals (kWh, charge window, savings).

### 2. Bill tab (Bill Outlook impact)

- Show the planned Charge 1 / Charge 2 charging kWh in Bill Outlook as a dedicated **Planned EV
  Charging** callout (per-charge / per-day totals only — e.g., *"Next 2 planned charges: about
  50 kWh · est. $5.50 Off-Peak"* and whether it uses export cushion or grid rate).
- **No double-counting:** Because Bill Outlook's 28-day historical baseline already includes typical
  past EV charging, keep the headline projected bill anchored to history rather than blindly adding
  planned EV kWh on top of it (optionally offer a "what-if" toggle for unusual/extra trips).

### 3. Proactive nudges (iOS local notifications)

- Schedule **iOS local notifications** (`UNUserNotificationCenter`) on device whenever the app
  refreshes the Next-2-Charges plan (no server cron or APNs push pipeline needed for the forecast).
- Send a calm, benefit-first nudge (at most once per charge cycle, respecting quiet hours) ahead of
  Charge 1's optimal window when `D1` is within 48 hours, using per-charge/day totals only:
  - Example: *"Ioniq 5 has about 26 kWh of driving on Wednesday. Start charging at 8 PM tonight to
    save about $2.40."*
- Include a deep link straight to the Smart Shift tab for that EV job.

## Security & privacy

- **Secret `.ics` URLs:** Encrypted at rest (never returned in full to clients after save—show a
  masked URL or label only).
- **Minimal retention:** Store only the fields needed for the 10-day forecast (`displayTitle`,
  distance, kWh); do not persist full `DESCRIPTION`, `ATTENDEE`, or raw `LOCATION` strings beyond
  what's needed for the ignore list.
- **Deletion:** Deleting a calendar subscription or account purges all `SiteCalendarTripForecast`
  and `SiteIgnoredLocation` rows.
- **SSRF & resource bounds:** HTTPS-only fetch, private-IP blocking, strict byte/time/recurrence
  limits.

## Voice & copy

Follow [`docs/voice-and-terms.md`](../../voice-and-terms.md):

- Plain words: *"planned driving"*, *"rate period"*, *"Off-Peak"*, *"estimated"*, *"about"*.
- Benefit first: *"Start charging at 8 PM tonight to save about $2.40."*
- Calm tone: no exclamation marks, no tariff-engine jargon, no false precision.

## v2 SoC integration seam

When v2 adds live vehicle SoC, the planner and UI stay unchanged—only `VehicleSocSnapshot` gains
measured inputs (`confidence: 'measured'`):

1. **Generic telemetry webhook (`POST /api/site/[id]/vehicles/[jobId]/soc`):**
   - Authenticated with a per-vehicle bearer token (hashed in DB, rotatable in settings).
   - Accepts `{ socPct, rangeMiles?, odometerMiles?, chargingState?, timestamp? }` plus a thin
     adapter for **WiCAN Pro**'s native AutoPID JSON webhook payload.
   - Also works out of the box with **Home Assistant** and **iOS Shortcuts** (e.g., on CarPlay
     disconnect).
2. **Tesla Fleet Vehicle API (optional):**
   - Separate opt-in OAuth flow requesting `vehicle_device_data` only for users who explicitly link
     a Tesla vehicle (keeping Powerwall-only login untouched).

## Rollout phases

1. **Phase 1 — Server foundation (landed, PR #571):** Schema migrations, encrypted `.ics`
   fetcher/parser, `#tag` matcher, Apple Maps Server API client, daily trip chainer,
   `syncSiteCalendars`, `VehicleSocRepo`, and unit/fixture/Postgres tests.
2. **Phase 2 — Estimated SoC, pruning & Next-2-Charges planner:** Fold finished trips into
   `VehicleSocSnapshot` and prune in the sync transaction, pass owner emails for declined-event
   filtering, force re-sync on EV driving-settings edits, build the Next-2-Charges planner on
   Smart Shift's planning context, and expose API routes (web + iOS).
3. **Phase 3 — UI & Bill Outlook:** Smart Shift EV card + MapKit / MapKit JS planned-stops trip
   list with exclude/ignore controls, EV job driving settings, calendar subscription management,
   and Bill Outlook planned-charging callout (web + iOS).
4. **Phase 4 — Proactive nudges:** iOS local notifications (`UNUserNotificationCenter`) scheduled
   from the Next-2-Charges plan with Smart Shift deep linking.
5. **Phase 5 (v2) — Live SoC:** Per-vehicle webhook (WiCAN Pro / Home Assistant / Shortcuts) and
   optional Tesla Vehicle OAuth.

## Open questions to verify

1. **Apple Maps DPLA Attachment 6 §2.5 retention confirmation:** The owner is getting written
   confirmation from Apple or counsel on the temporary rolling-cache reading of §2.5 (Apple will
   not interpret license terms on the developer forums).
2. **`example.env` update:** The owner still needs to add `APPLE_MAPS_TEAM_ID`,
   `APPLE_MAPS_KEY_ID`, and `APPLE_MAPS_PRIVATE_KEY` to `example.env` (already set in Vercel
   Preview and Production).
