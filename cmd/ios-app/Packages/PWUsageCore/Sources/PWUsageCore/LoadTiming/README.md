# LoadTiming

Smart Shift's engine: the Jobs and their store, car charge steps, the forecast estimator and its
projections, `ActiveLoadTimingProjection` (active tariff label and active-period balance/marginal cost
from tariffs, cycle bill, and today's flow delta), and `SmartShiftEvaluator`, which picks the projection (solar forecast, then grid history,
then flat). The planner stops at a tariff name change because the next plan has a different billing
balance. It also stops at a changed rate inside the same period because it prices each balance with
one buy/sell pair. `SmartShiftDiagnostics` records a pass as JSON and replays it offline.
`SiteJob`, `SiteJobsSnapshot` and `SiteJobRequest` are the wire model for the server's Jobs API
(`/api/site/[id]/jobs`), mirroring the web's `SiteLoadProfile`.
`JobsSyncState` holds the optimistic-sync rules (confirmed list, pending requests, rollback) and
`SiteJobsSnapshot.applying` the local guess for each request.

Jobs live on the server. `LoadProfileStore` is a per-site optimistic cache over it: it shows the last
saved list (`SiteJobsCache`, one entry per site) at once, fetches at most every 60 s, queues edits one at
a time through a `SmartShiftJobsTransport` (the app supplies the HTTP half) and rolls an edit back when
the server refuses it. Creates and duplicates are awaited rather than optimistic. A write that gets no answer
at all marks the list as the saved copy (`.showingCached`), as a failed fetch does, until a write or
fetch lands. The pre-server
`UserDefaults` copy (`LoadProfileStore.legacyStorageKey`) is deleted, never read or uploaded.
`LoadProfileStore.message(for:)` is public and turns a write error into the readable text the app shows.
The cache is per site and `SiteJobsCache.removeAll()` forgets every site at sign-out. A refused reorder (400) or a
missing Job (404) refetches the list once. Edits that collapse keep a target the earlier edit lifted.
When fetches overlap, only the newest may publish its answer. At sign-out the app calls `invalidate()` on
every store before clearing the cache, so a reply still on its way can't save the Jobs again.
The app keeps one store per site for the session (`PWUsageAppModel.loadProfileStore(siteID:)`), so
leaving a home and coming back finds the same queue and any write still in flight.

Which Job the page shows belongs to this phone: `JobPickStore` keeps one pick per site in
`UserDefaults`, `selectProfile(id:)` saves it and sends nothing, and the server's selected and last-EV
flags are ignored. `selectedProfileID` is the saved pick while that Job exists, otherwise the first Job
(the pick stays saved, so it applies again if the Job returns). `JobPickStore.removeAll()` runs beside
`SiteJobsCache.removeAll()` at sign-out, and a store that was invalidated saves no pick.

The charge sheet opens on the level the page shows (a plan's estimate can differ from the saved one).
`CarChargeSheetModel` holds that level and the edit rules; `updateCarCharge(shownCurrent:)` sends a pick
equal to the saved level when the page showed another.

**App side**

- `PWUsage/Views/LoadTiming/`: `LoadTimingView` and its extensions build the one Smart Shift page that
  every Job uses (`Page/`: `SmartShiftPage` owns the layout and the 640 pt two-column rule, with an
  answer card, battery card, trips or start-time section, notices and the title menu). `SmartShiftAnswer`
  picks the server plan or the on-device estimate; `SmartShiftPresentation` holds card copy and display
  decisions (its `evaluate` wraps `SmartShiftEvaluator` and supplies the forecast note);
  `SmartShiftDetailsView` is the "How this is worked out" sheet, where the numbers and bank chart live.
  For a car, the trips section is `SmartShiftTripMap` (`Page/`): the next three trips over a map of home and
  their stops. One column: the list sits over the lower part of a map that can't be dragged, and a tap on it
  opens all trips; at accessibility text sizes the map goes above the list. Two columns (640 pt): the list
  moves left and the map fills the right, draggable. Picking a row highlights its pin and fits the map to it;
  with no stop for any shown trip, the list stands alone. `LoadTiming/Trips/` is the full-screen map of every
  trip (`EvTripsScreen`, its list, and `EvTripsModel` with the exclude / combine / ignore-place queue); closing
  it returns to the page's own pick. A picked day or trip also shows its driving routes (`EvTripRoutes`, asked of
  Apple Maps on the phone and kept in memory only). Stops come only from the in-memory `EvMapStops`, never saved.
- `PWUsage/State/Home/DashboardCoordinator+LoadTiming.swift`: when a pass runs.

**Tests:** `Tests/PWUsageCoreTests/LoadTiming/`. Shared fixtures: `Support/SmartShiftFixtures.swift`
and `Support/SmartShiftScenario.swift`.
