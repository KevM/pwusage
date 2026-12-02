# Day

The day energy screen and the chart behind the Home preview.

- `DayEnergyView` is the screen: a date header, `DayEnergyChart` and the totals tiles. It calls
  `DashboardCoordinator.dayScreenAppeared()` when it opens. The previous/next arrows are built but
  hidden until past days ship.
- `DayEnergyChart` is the Swift Charts view over a `DayChartModel` (PWUsageCore). `compact` is the
  Home preview (solar, usage and forecast; no axes, bands or touches, so a tap reaches the Home
  link). Otherwise it shades the rate bands and a drag reads the slot and the forecast.
- `DayEnergyPresentation` formats the scrub readout and the VoiceOver summary.
- `DayChartVisibility` is what the chart draws (each line and the forecast) and the Y range that
  fits it. `DayChartFilterMenu` (in `DayEnergyView`) edits it from the top bar; the menu stays open
  while toggling.
- `DayChartReadoutViews` holds the scrub callout, the legend and the line swatches. The chart keeps
  room above the plot as tall as the largest callout: the legend sits there, and while scrubbing the
  callout (a selection annotation) draws there, so nothing moves and the finger never covers it.
- On a phone in landscape the screen is just the chart, filling the height without scrolling: the
  date becomes the title, and the tab bar and totals tiles are hidden.

Data source: `coordinator.todayFlowDay`, read from the on-device history store,
`coordinator.todayRateBands` from the saved rate plan, and the solar forecast, which the day screen
and Home's first live update load when missing. Home (`DashboardView.todayContent`) links the preview to this screen once the day
has readings. Demo mode fills the history store through `DemoAPI`, so it needs nothing of its own.
