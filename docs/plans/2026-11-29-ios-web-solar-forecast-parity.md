# iOS and web solar forecast parity

iOS fetches hourly radiation directly from Open-Meteo and runs the conversion and correction on
the device. Foreground and background refresh use the same on-device provider, raw forecast cache
and device-wide request ledger. Web pages and the solar forecast cron use the existing server
cache, demand marker, refresh lease and quota.

## Matched inputs

The [shared fixture](../../cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/SolarForecast/matched-open-meteo.json)
runs through the native iOS provider and the web refresh service using the same four-plane setup,
location, weather, hourly actuals, prior raw forecast values and evaluation clock. It crosses the
November fall-back in America/Chicago. The tests compare all 97 raw and corrected hourly powers
within 0.00000001 kW. They check UTC boundaries, the missing elapsed hour, the AC cap, and correction
with zero, one and five complete measured hours. Native coverage tests also include the spring
transition. The web Wasm tests exercise the UTC request edges in Honolulu, Sydney and Kiritimati.

- Open-Meteo radiation is mean W/m² for the hour ending at the provider timestamp. The model
  evaluates solar position at that hour's midpoint and emits mean kW. Correction pairs fully
  covered UTC forecast hours with measured Wh. Site-local dates determine coverage and forecast
  lead, and the local start hour determines the correction factor. Repeated local hours remain
  separate UTC intervals.
- Both paths request two past and four forecast UTC days. Required coverage runs from the
  evaluation instant through the end of tomorrow at the site. Available hours from yesterday
  support balance projection. An extra forecast day can extend cache coverage across midnight.
  Missing elapsed radiation is skipped. Missing required radiation rejects the batch.
- A saved manual layout takes precedence over detection on both paths, including layouts with
  more than three faces. Unspecified geometry uses the largest detected plane when available,
  then 180° azimuth and 20° tilt. The manual inverter cap applies when all systems have a rating.
  Install dates still determine which systems contribute to Solar Health's historical reference.
- Phone forecasts are keyed by account, site, model, location, geometry, AC cap and site time
  zone. The manual save or detection timestamp also identifies the cache revision. A changed
  revision bypasses the old batch, and the foreground drops the old publication when it reads
  the new setup. A matching fresh automatic refresh reuses the batch. A manual Smart Shift
  refresh can still request weather, subject to the same provider backoff and budget.
- Both use separate same-day and day-ahead correction. Five complete samples are needed for an
  hour-specific factor. Fewer use the cohort-wide factor when available. With no eligible pairs,
  the factor is 1. The phone keeps enough raw captures for day-ahead training on the earliest
  eligible site-local day, including across DST.

## Independent refreshes

Production values can differ because iOS and web fetched different weather runs or accumulated
different raw training captures. Web serves the corrected snapshot stored at its last refresh.
iOS can recompute correction for a cached raw batch when newer actuals exist on the phone.
The server reads archive actuals, while iOS uses the actuals it has synced. Both exclude
incomplete or unelapsed hours from training. A site or device may have too little paired
history and fall back to the raw forecast. Bill Outlook and Smart Shift retain their existing
history and forecast-free fallbacks when no usable forecast is available.

## Request boundary and upgrade verification

The iOS app requests site authorization, billing, load-planning context and solar history from
PWUsage. The shared setup adapter uses the site solar-system and layout routes. The tests check
that opening and revalidating the mobile
bill and shared solar setup record zero server demand touches, quota reservations and provider
calls. The phone transport test checks the direct Open-Meteo host, a single call across repeated
automatic refreshes, and a 429 deferral that also blocks a manual retry.

The native tests use the existing SolarLayoutRecord shape and exercise both previously saved
detected setups and manual-only setups, including background entry and a layout edit. The native
shared-setup adapter and one-time upload belong to item 2. The fixture verifies the inputs those
paths must supply to forecasting. A signed-in physical-phone upgrade through item 2 remains
the pending verification.

Server-only forecasting is a separate decision. Revisit it with measured cross-client cache hit
rates and provider calls under peak demand. Compare calls per active site and confirm the shared
server quota still has headroom after serving mobile traffic.
