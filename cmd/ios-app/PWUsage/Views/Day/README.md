# Day

The day energy screen and the chart behind the Home preview.

- `DayEnergyView` is the screen: a date header, `DayEnergyChart` and the totals tiles. It calls
  `DashboardCoordinator.dayScreenAppeared()` when it opens. The previous/next arrows are built but
  hidden until past days ship.
- `DayEnergyChart` is the Swift Charts view over a `DayChartModel` (PWUsageCore). `compact` is the
  Home preview (solar and usage, no axes or scrubbing); otherwise touching the chart reads a point.
- `DayEnergyPresentation` formats the scrub readout and the VoiceOver summary.

Data source: `coordinator.todayFlowDay`, read from the on-device history store, plus the solar
forecast intervals. Home (`DashboardView.todayContent`) links the preview to this screen once the day
has readings. Demo mode fills the history store through `DemoAPI`, so it needs nothing of its own.
