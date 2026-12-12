# Day

The day energy screen and the chart behind the Home preview.

- `DayEnergyView` (+ `DayEnergyView+Navigation`) is the screen: a top-bar calendar date picker
  button (with a `Today` jump button on past days), `DayEnergyChart`, and `DayMetricToggleGrid`
  (compact 2×2 metric totals that double as chart series toggles). In landscape it switches to a
  full-bleed canvas with `DayLandscapeTopBar` floating above the charts. It calls
  `DashboardCoordinator.dayScreenAppeared()` when it opens and loads/pre-caches past days via
  `DashboardCoordinator.flowDay(for:timeZone:)`.
- `DayEnergyChart` (+ `DayEnergyChart+Plot`, `DayEnergyChart+Gestures`) is the Swift Charts view
  over a `DayChartModel` (PWUsageCore). `compact` is the Home preview (all four series, forecast,
  and subtle rate-band shading; no axes, readout or touches, so a tap reaches the Home link).
  Otherwise it has a fixed-height readout bar, collapsible Energy and `DayBatterySocChart`
  disclosures, pinch-to-zoom, panning while zoomed, directional-lock day swipes, and instant drag
  scrubbing synced across both charts.
- `DayEnergyPresentation` formats the scrub readout (including battery SoC), date titles, and the
  VoiceOver summary.

Data source: `coordinator.todayFlowDay` (for today) or `coordinator.flowDay(for:timeZone:)` (for
past days, reading the on-device history store and falling back to `/api/site/[id]/days`), rate
bands from the saved rate plan, and the solar forecast for today. Home (`DashboardView.todayContent`)
links the preview to this screen once the day has readings. Demo mode fills the history store
through `DemoAPI`, so it needs nothing of its own.
