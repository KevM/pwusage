# Widget sparklines — design

Date: 2026-12-01 · Size: small change (iOS only, no server or contract change)

## Intent

The Home dashboard now draws subtle sparklines behind the Today tiles (PR #520). The user loves
them and wants the same curves on the Today's Energy widgets, so the widget reads like the
dashboard at a glance.

## Goals

- Sparklines behind the metric tiles on all three widget sizes:
  - **Large** — same look as the dashboard (`MetricTile` card surface, already supported).
  - **Medium** — the dashboard's card look on its compact tiles (a quieter variant read as missing).
  - **Small** (single metric) — a white curve over the full-bleed metric fill (currently suppressed
    for `.onFill`).
- Same data and shape as the dashboard: `PowerSparklines.daySoFar(day:solarForecast:)`, including the
  dotted, device-corrected solar forecast on the Solar tile.
- The curve keeps up with the widget's own `/live` totals between app launches.

## Non-goals

- Moving the full `SolarHistoryStore` into the App Group. Today's record in the shared file is a
  first step that later work can grow from, not part of this change.
- Live (recent-window) sparklines, Live Activities, Control Center, TRMNL.
- Any server or mobile-contract change.

## Anti-goals

- A curve that visibly disagrees with the totals beside it.
- A late widget write that undoes logout or overwrites the app's selection file.
- Text that becomes harder to read on the small widget's color fill.

## Constraints

- Widget extension compiles `PWUsageWidgets/` and `Shared/` and links `PWUsageCore`; it cannot read
  the app's Application Support (where `SolarHistoryStore` lives). The App Group container is a
  shared folder both targets can read and write.
- Existing safety rules in `TodayEnergyWidgetRefresh`: the widget never writes the app's selection
  file; 401/403 records a nil snapshot so revoked data is not shown offline; `clear()` on logout.
- Lint budgets (`swiftformat --lint`, `swiftlint --strict`, zero warnings) and the shared-copy rules
  in `docs/voice-and-terms.md` (no new user-facing strings expected beyond accessibility).

## Approaches considered

1. **Server adds a `sparklines` field to the mobile live response.** Always fresh, but changes the
   contract on both sides and cannot carry the device-corrected forecast. Not chosen.
2. **Widget fetches today from the existing days endpoint only.** No app change, but no forecast
   and an extra request on every refresh. Not chosen on its own.
3. **App writes today's day record, totals and corrected forecast to the App Group; widget
   computes sparklines itself, and tops up the day record from the days endpoint when its `/live`
   totals are newer.** Chosen (user direction): matches the dashboard exactly, works offline, and
   stays fresh between launches.

## Design (as agreed)

- **Shared today file.** `TodayEnergySnapshot` gains today's `EnergyFlowDay` and today's corrected
  solar forecast intervals (from `SolarForecastPublication`) as new optional fields (`flowDay`,
  `solarForecast`). No version bump: the file stays v2 (`version == 2`), so v2 files without the new
  fields still decode and read as "no flow day" until the app rewrites the file on next refresh.
  The app saves whenever the totals, `todayFlowDay` or the forecast publication change.
- **Codable.** `EnergyFlowDay` (currently `Decodable` only) and the forecast interval type become
  `Codable`.
- **Widget rendering.** `TodayEnergyWidgetContent` and `TodayEnergySingleMetricContent` build
  `PowerSparklines.daySoFar(day:solarForecast:)` from the snapshot and apply them with
  `TodayEnergyPresentation.applying(_:to:)` when the day record is for the snapshot's local date.
- **Widget freshness.** When the widget's `/live` result has `energyDataThrough` later than the
  stored day record's last reading, it also fetches today from `/api/site/:id/days?from=<today>`
  (reusing `SiteDaysResponse`) and stores the day in its own refresh cache file, never the app's
  file. Fetch failure keeps the last saved curve. Same in-flight coordinator, same 401/403 handling.
- **Sign-out.** Existing `clear()` already removes both files.

## Left to the builder (calls made, flag if wrong)

- Exact opacities for the compact and on-fill sparkline variants — tune against widget previews in
  light and dark; on-fill uses white with the leading fade so labels stay legible.
- Whether the forecast stored is trimmed to today's intervals only (expected: yes, keeps the file
  small).
- File-size check: target well under ~30 KB for the shared file.
- Tests: snapshot round-trip (v2 encode/decode with the optional flow fields), widget refresh tops up the day only when `/live` is
  newer and never writes the selection file, sparklines applied to medium/large/small layouts.
