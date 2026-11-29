# Solar forecast on the live "Today" chart

Date: 2026-11-28 · Size: small change · Web app only

## Intent

On the live page (`/site/[id]/live`), show where today's solar production is
expected to go, so the owner can see what is still coming before sunset.

## Goals

- A dotted, light solar-amber line for the forecast (the usual "expected
  production" look), drawn across all of today's daylight hours.
- Before now it sits behind the actual solar line, so the morning can be
  compared with the forecast. After now it carries on alone to sunset.
- When a site has no forecast, the chart looks exactly as it does today.

## Non-goals

- TRMNL and History keep showing the day so far. Possible follow-up.
- No forecast for the other series (usage, grid, battery). No forecast numbers
  in the totals row.
- No iOS changes.

## Anti-goals

- Making the live page slower or blocking it on Open-Meteo. The page must
  never wait for a forecast fetch.
- An empty chart area after sunset.

## Approaches

- **A. Run the chart until the forecast says solar ends (picked).** The x-axis
  runs from midnight to the later of now and the forecast's last non-zero solar
  interval plus a short margin. After sunset the forecast has nothing left
  to show, so the chart shrinks back to "day so far" and matches TRMNL and
  History again. Only the daytime view differs, and that's when the forecast
  is useful.
- B. Always run to midnight. Fixed axis, but it differs from TRMNL and History
  all day and leaves an empty right side every evening.
- C. Keep the axis and add a "≈X kWh more expected" line of text. Doesn't
  show the curve, which is what was asked for.

## Design

- **Data.** `site/[id]/live/page.tsx` calls `getSolarForecastForSite(site,
  { now, allowBlockingRefresh: false, scheduleBackground: after })`, the
  same way the Bill tab does. A `'ready'` result passes its intervals
  (clipped to today in the site's timezone) and attribution through
  `LiveDetailView` to `TodayEnergyChart` as an optional `solarForecast` prop.
  `'none'` passes nothing.
- **Axis end.** `max(now, lastNonZeroForecastEnd + 30 min)`, capped at the next
  site midnight. Hour labels already step every 6 hours. They extend to the new
  end.
- **"Now" marker.** A thin vertical line at now, only when the axis runs past
  now, so it's clear where actual data stops.
- **Y scale.** Includes the forecast's peak, so the line is never clipped.
- **Mark.** `strokeDasharray` dots (round caps, e.g. `0 4`) in a lighter
  solar amber. Battery keeps its dashes, so the two stay distinct.
- **Legend.** A "Forecast" entry with a dotted swatch and the expected kW at
  the current time. Below the chart, a small "Forecast by Open-Meteo." link
  (required attribution).
- **Accessibility.** The chart's `aria-label` mentions the forecast when
  it's shown.
- **Logic placement.** Interval clipping, the axis-end rule and building the
  forecast path go in a small pure helper next to the chart, unit-tested
  (TDD), rather than inline in the component.

## Left to the builder

Exact amber shade (meeting the contrast rules from PR #466 in both themes), the
margin after the last non-zero interval, and the test fixtures.
