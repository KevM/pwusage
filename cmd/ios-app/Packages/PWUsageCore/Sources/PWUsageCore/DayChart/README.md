# DayChart

`DayChartModel` is the pure presentation model for the day energy chart: it turns one site-local
day of 5-minute `EnergyFlowDay` slots (Wh) into kW points, today's solar forecast, the Y domain, the
axis end and the day's totals. `selection(at:)` snaps a drag to its slot and carries the forecast
there, including past the last reading. `DayChartRateBands` splits the day into rate period bands.
The iOS Home preview and day screen render these. Nothing here fetches data or formats text.

**Tests:** `Tests/PWUsageCoreTests/DayChart/`.
