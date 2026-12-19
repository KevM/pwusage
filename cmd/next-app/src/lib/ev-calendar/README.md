# Calendar-driven EV trips (`src/lib/ev-calendar`)

Server side of the calendar EV charging forecast (Phases 1–3: ingestion, SoC estimation & pruning, Next-2-Charges planner, MapKit JS presentation helpers, and API routes). Design:
[`docs/superpowers/specs/2026-12-07-calendar-ev-charging-forecast-design.md`](../../../../../docs/superpowers/specs/2026-12-07-calendar-ev-charging-forecast-design.md).

The [emergency calendar switch](../../../../../docs/operations/incident-response.md#emergency-controls) returns `paused` before new syncs, including forced refreshes. Transient map requests return no stops even on cache hits. Existing trips remain stored.

## Pipeline

`calendar-sync-service.ts` syncs all of a site's calendars together (`syncSiteCalendars`), with
injected dependencies:

1. **Fetch** (`ics-fetch.ts`): `webcal://` → `https://`, HTTPS only, no embedded credentials, every
   resolved address must be public (checked in the socket `lookup` hook, so DNS rebinding cannot
   slip a private address in), at most 3 redirects (each re-checked), 8 s, 2 MB after
   decompression. Conditional GET with `ETag` / `Last-Modified`.
2. **Parse** (`ics-parse.ts`): top-level VEVENTs only (VALARM ignored), at most 5,000 events.
3. **Expand** (`ics-recurrence.ts`): yesterday through today + 10 days in the site zone. Supports
   `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY` with `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY` (with ordinals for
   monthly/yearly), `BYMONTHDAY`, `BYMONTH`, `BYSETPOS` (how Outlook writes "first Tuesday"),
   `WKST`, plus `RDATE`, `EXDATE` and `RECURRENCE-ID` overrides. Yearly `BYDAY`/`BYMONTHDAY` without
   `BYMONTH` cover every month. Anything else (`HOURLY`, `BYYEARDAY`, year-relative ordinals like
   `FREQ=YEARLY;BYDAY=20MO`, …) is counted as unsupported, not guessed, unless its `UNTIL` is
   before the window.
   Rules without `COUNT` jump straight to the window; each rule stops after 1,000 periods and the
   calendar after 2,000 instances. Zoned and floating times keep their wall clock across DST; a
   UTC (`Z`) `DTSTART` repeats at the same UTC time. Instances in a spring-forward gap are skipped
   and not counted toward `COUNT` (RFC 5545). A rule with an impossible `UNTIL` date, or a series
   with a `RANGE=THISANDFUTURE` override, counts as unsupported. TZIDs may be IANA, vendor-prefixed (`/mozilla.org/…/America/New_York`) or
   common Windows names; unknown ones use the site zone.
4. **Filter and attribute** (`calendar-trips.ts`): drops events with no location, virtual
   locations (meeting links, phone numbers, "Online", "WFH", …), `TRANSP:TRANSPARENT`, declined
   events, all-day and cancelled events, and ignored places. `#tags` in `SUMMARY`/`DESCRIPTION`
   pick every matching car; untagged events go to the car marked `isDefaultCalendarCar` (or the
   only EV job) unless the calendar is tagged-only. Starter cars are explicit defaults. Adding a
   second car preserves a legacy implicit default unless the owner chose otherwise. With multiple
   cars and no default, the forecast's optional `calendarSummary` prompts the owner to choose one.
   Web and iOS show this summary across all cars, counting unfinished, included, routable trips.
   Declined: owner email(s) are passed to `attributeTrips` so the calendar owner's `ATTENDEE`
   line decides when present (falling back to all-declined otherwise).
5. **Chain** (`trip-chainer.ts`): per car and site-local day, across all of the site's calendars,
   Home → events → Home. Two events chain (A → B) when the gap is under 90 minutes or shorter than driving home and back; otherwise
   A → Home → B. Events whose home round trip exceeds their calendar's driving limit are kept with
   `over_driving_limit`; unresolvable places with `location_not_found`. Wall kWh =
   `(miles / efficiencyMiPerKwh) / chargingEfficiency` (null until the car has an efficiency).
   Maps lookups run up to 6 at a time across all days, and Home → stop legs go out as one batched
   `/v1/etas` call; `map-stops` shares one in-flight load per site and geocodes concurrently too.
6. **Store & prune** (`ev-calendar-repo.ts`): in one transaction, folds finished trips' wall kWh (and
   prorated `dailyBaselineMiles`) into `VehicleSocSnapshot` (`estimated`, only when newer than the
   latest anchor), deletes finished trip rows (`end_at <= now`) so `SiteCalendarTripForecast` holds only
   the rolling 10-day forecast (Attachment 6 §2.5), replaces future trips, and records each fetch if
   `forecastBasis` is unchanged; otherwise re-plans (Maps results cached in memory), up to 3 times.
7. **Plan** (`charge-planner.ts`, `ev-calendar-forecast-service.ts`, `ev-charge-detection.ts`):
   walks up to 10 days of daily driving + `dailyBaselineMiles` from the resolved `VehicleSocSnapshot`,
   finds deadlines `D1` and `D2` before dipping below `comfortFloorPct`, compares a full pre-`D1`
   charge against an urgent split (minimum for `D1` plus a 5% margin before departure, followed by a
   cheaper post-trip top-up to target when the same total energy saves at least `$0.50` and no
   cheaper pre-`D1` window fits the full charge), detects recent home EV-scale loads
   for 1-tap confirmation, and produces headless-safe DTOs + Bill Outlook totals (per-charge/day totals
   only; per-trip distances appear only on trip routes paired with MapKit / MapKit JS via transient
   in-memory `map-stops`).
8. **Hooks** (`job-sync-hook.ts`, `efficiency-units.ts`, `forecast-presentation.ts`): Smart Shift job
   updates record manual SoC anchors and force calendar re-syncs (`{ force: true }`) when driving
   settings change.

Plan edits (excluding a trip, ignoring a place, changing or deleting a calendar, and account
deletion removing a user's calendars from a shared site) lock the site's
calendar rows, so they serialize with the replacement, and clear every calendar's
`last_parsed_at`: the next sync re-reads all of them (no 304) and re-chains the site, so no trip
stays routed around a stop that changed. Car settings live on Smart Shift jobs; after changing a
car's efficiency or tags, sync with `{ force: true }`.

The first sync of each site-local day ignores the validators (the window moved); later syncs that
day get a 304 and cost no parsing or Maps calls. When any calendar changed, the unchanged ones are
re-read too, since chaining needs every calendar's events. Stored trips always come from one
route calculation: if a calendar read earlier today fails, the site's previous forecast is kept and
the next run retries; if one not read today fails, the others are planned without it and its stale
trips are cleared.

## Privacy and Apple Maps terms

- The `.ics` URL is a bearer secret: AES-GCM encrypted via `encryptSecret` in `../token-crypto.ts`
  with its row id as AAD. Only `listSubscriptionsForSync` decrypts it; responses show `urlHost`.
  Never log it. Key rotation re-encrypts it (`calendar-secret-backfill.ts`, run by
  `scripts/encrypt-tesla-tokens.ts`; see `Authentication.md`).
- **Apple Attachment 6:** never persist geocoded coordinates, place payloads, addresses or route
  geometry. `apple-maps-client.ts` and its `TripRouter` keep them in memory for one sync. Stored
  trips hold only a hashed UID (`eventUidHash`), a title of at most 60 characters with tags removed,
  distance, kWh, and a per-site salted location hash (for "ignore this place").
- Deleting a subscription removes its trips; deleting a car job removes its trips and charge
  snapshots; deleting an account removes the calendars that user subscribed, even on a shared site
  that stays (`account-deletion-repo.ts`).

## Apple Maps

`APPLE_MAPS_TEAM_ID`, `APPLE_MAPS_KEY_ID`, `APPLE_MAPS_PRIVATE_KEY` (`.p8` PEM). The client signs an
ES256 auth token (`../es256-jwt.ts`, shared with APNs), exchanges it at `/v1/token`, then calls
`/v1/geocode` (biased to the home with `searchLocation`) and `/v1/etas` (driving, 10 destinations
per call). A 401 refreshes the access token once; 429 surfaces as `maps_rate_limited`.

## Charge snapshots

`vehicle-soc-repo.ts` stores `VehicleSocSnapshot` rows (manual, estimated or measured). Phase 2's
estimated charge reads `latest()`; v2 telemetry webhooks write `confidence: 'measured'` rows to the
same table.

## Tests

Unit and fixture tests sit beside each module (`npm test -- --run src/lib/ev-calendar`). The storage
test, `ev-calendar-postgres.test.ts`, runs in the isolated PostgreSQL harness:
`npm run test:hold:postgres`.

To try a real calendar against Apple Maps without writing anything, run
`npx tsx scripts/ev-calendar-dry-run.ts --site <siteId>` with `EV_CALENDAR_ICS_URL` and the
`APPLE_MAPS_*` keys set (see the script header for flags). It prints each trip's title, miles and
kWh, never the URL or event locations.
