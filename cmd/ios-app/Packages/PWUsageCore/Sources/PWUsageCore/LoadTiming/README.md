# LoadTiming

Smart Shift's engine: saved Jobs and their store, car charge steps, the forecast estimator and its
projections, and `SmartShiftEvaluator`, which picks the projection (solar forecast, then grid history,
then flat). `SmartShiftDiagnostics` records a pass as JSON and replays it offline.
`SiteJob`, `SiteJobsSnapshot` and `SiteJobRequest` are the wire model for the server's Jobs API
(`/api/site/[id]/jobs`), mirroring the web's `SiteLoadProfile`.
`JobsSyncState` holds the optimistic-sync rules (confirmed list, pending requests, rollback) and
`SiteJobsSnapshot.applying` the local guess for each request; the app's store drives them.

**App side**

- `PWUsage/Views/LoadTiming/`: `SmartShiftPresentation` (card copy and display decisions; its
  `evaluate` wraps `SmartShiftEvaluator` and supplies the forecast note) and the views.
- `PWUsage/State/Home/DashboardCoordinator+LoadTiming.swift`: when a pass runs.

**Tests:** `Tests/PWUsageCoreTests/LoadTiming/`. Shared fixtures: `Support/SmartShiftFixtures.swift`
and `Support/SmartShiftScenario.swift`.
