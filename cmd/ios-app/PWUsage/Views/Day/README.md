# Day

The day energy screen and the chart behind the Home preview.

- `DayEnergyView` is the screen: a date header, `DayEnergyChart` and the totals tiles. It calls
  `DashboardCoordinator.dayScreenAppeared()` when it opens. The previous/next arrows are built but
  hidden until past days ship.
- `DayEnergyChart` is the Swift Charts view over a `DayChartModel` (PWUsageCore). `compact` is the
  Home preview (solar, usage and forecast; no axes, bands or touches, so a tap reaches the Home
  link). Otherwise it shades the rate bands and a drag reads the slot and the forecast.
- `DayEnergyPresentation` formats the scrub readout and the VoiceOver summary.
- `DayChartVisibility` is which lines the chart draws, and the Y range that fits them.
  `DayMetricToggleTile` wraps each totals tile: a tap hides or shows its line (hidden tiles are
  muted), and holding a tile keeps only its line (several can be held at once; holding the lone
  shown line brings all back). The
  forecast and the solar-covered shading ride with solar.

Data source: `coordinator.todayFlowDay`, read from the on-device history store,
`coordinator.todayRateBands` from the saved rate plan, and the solar forecast, which the day screen
and Home's first live update load when missing. Home (`DashboardView.todayContent`) links the preview to this screen once the day
has readings. Demo mode fills the history store through `DemoAPI`, so it needs nothing of its own.
