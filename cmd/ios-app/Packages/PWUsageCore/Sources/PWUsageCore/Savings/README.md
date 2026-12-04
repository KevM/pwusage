# Savings

The Savings and Payback calculations: the savings report against a fixed comparison plan, scenario
flows, rate growth, and the payback projection for system costs. All six scenario
costs use the intervals covered by both rate plans. The Wasm bridge runs the same
calculator and can supply a measured solar aging rate for Payback.

`SavingsCalculator.compute` prices every billing cycle and builds the report from the cycle results
(`report(cycleResults:…)`). The server prices runs of cycles instead (`SavingsCalculator+Runs.swift`:
`cycles`, `priceRun`), carrying the fixed-rate battery scenario's state between them
(`SavingsBatteryCarry`), and caches each `SavingsCycleResult` (`SavingsCycleResult.swift`; day statuses
encode as calendar-day runs). Pricing in runs gives exactly the `compute` report.

**App side**

- `PWUsage/State/Home/DashboardCoordinator+SolarAnalysis.swift`: refreshes the authenticated
  server snapshot used by Bill and Solar System. `SavingsModel.swift` computes from local demo fixtures.
- `PWUsage/Models/Savings/SavingsHistoryCoverage.swift`: ties older-history state to labels and copy.
- `PWUsage/Views/Shared/SavingsPresentation.swift`, `PaybackPresentation.swift` and the Bill and
  Solar System views.

**Tests:** `Tests/PWUsageCoreTests/Savings/`.
