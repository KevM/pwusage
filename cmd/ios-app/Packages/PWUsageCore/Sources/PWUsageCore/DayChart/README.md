# DayChart

`DayChartModel` is the pure presentation model for the day energy chart: it turns one site-local
day of 5-minute `EnergyFlowDay` slots (Wh and battery SoC %) into kW points, today's solar forecast,
dynamic Y domains for toggled `DayChartSeries` subsets, continuous battery SoC runs, the axis end
and the day's totals. `DayChartZoom` computes clamped X-axis zoom and pan ranges. `selection(at:)`
snaps a drag to its slot and carries the forecast and battery level there, including past the last
reading. `DayChartRateBands` splits the day into rate period bands. `PowerSparklines` builds recent
and day-so-far normalized sparklines from `EnergyFlowDay` or `SiteDayRecord` flow slots for the Live
power and Today so far tiles. `TodayEnergySnapshot+Sparklines.swift` gives the widget snapshot the
same day-so-far sparklines. The iOS Home preview, Live power card, Today so far card and day screen
render these. Nothing here fetches data or formats text.

**Tests:** `Tests/PWUsageCoreTests/DayChart/`.
