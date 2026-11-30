# DayChart

`DayChartModel` is the pure presentation model for the day energy chart: it turns one site-local
day of 5-minute `EnergyFlowDay` slots (Wh) into kW points, today's solar forecast, the Y domain, the
axis end and the day's totals, and snaps a scrub time to its nearest slot. The iOS Home preview and
day screen render it. Nothing here fetches data or formats text.

**Tests:** `Tests/PWUsageCoreTests/DayChart/DayChartModelTests.swift`.
