# SolarForecast

The solar forecast: Open-Meteo client and provider, the forecast service, the request ledger and
automatic cache, history and correction, and site-local day math (`SiteLocalDays`).

iOS owns its provider calls, cache and backoff. Web uses the same conversion and correction through
Wasm with its own refresh path. See the [parity notes](../../../../../../../docs/plans/2026-11-29-ios-web-solar-forecast-parity.md)
for coverage, matched inputs and expected differences.

**App side**

- `PWUsage/State/Home/DashboardCoordinator+Solar.swift` and `+AutomaticForecast.swift`, and
  `PWUsage/State/Solar/BackgroundSolarForecastRefresh.swift`: when forecasts refresh.
- `PWUsage/Views/Solar/`: settings and display.

**Tests:** `Tests/PWUsageCoreTests/SolarForecast/`. Shared support:
`Support/SolarForecastTestSupport.swift`.
