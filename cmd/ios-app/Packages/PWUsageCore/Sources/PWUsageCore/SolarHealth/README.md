# SolarHealth

Solar health scoring: the baseline and its score, the classifier and its aging rules, the health pass
and its cache, yearly fits against a weather reference, and the owner's manual layout model.
Solar Health evaluates systems installed by the date it models. The operational forecast uses the
configured layout and shares its geometry defaults with web. The health pass accepts
a cache-free context for Wasm replay. The signed-in app reads the server's classified report and compact house inspection data from the
solar analysis snapshot. Demo and on-device debug runs can still use `SolarHealthCache`.

**App side**

- `PWUsage/State/Solar/SolarHealthModel.swift` and `SolarHealthPass+Run.swift`: running a pass.
- `PWUsage/State/Solar/ManualSolarLayout+Editing.swift`: editing the manual layout.
- `PWUsage/Views/SolarSystem/`: the Solar System screens.

**Tests:** `Tests/PWUsageCoreTests/SolarHealth/`, plus the opt-in 10-year degradation backtests in
`DegradationBacktest/` (`run-core-tests.sh --full`).
