# SolarLayout

Solar layout detection: sun position, clear-day selection, plane fitting and shading, readiness,
the site's layout record, and the history onboarding
checkpoint rules (`SiteHistoryCheckpoints`). The app no longer runs detection or onboarding: the web
app compiles these files into its Wasm bridge (`cmd/next-app/scripts/build-pwusage-core-wasm.sh`)
and the server runs them, so they stay here.

`ServerSolarSystem.swift` holds the wire types for the server's solar setup body
(`ServerSolarSystem`), decoded with `MobileContractDecoder.make()`.

`SiteDeepHistoryStart.swift` says where the user's load of older history starts: just below the year
the phone syncs, whatever the server's onboarding cursor says (those days are on the server, not the
phone), with the server's history start.

`ServerSolarLayoutMapping.swift` maps the server row to `SolarLayoutRecord` and the manual layout
both ways (`ManualSolarLayout(server:siteID:calendar:)`, `ServerManualLayout(_:calendar:)`). Server
rows without an id get a deterministic UUID (SHA-256 of site, position and content); outgoing ids
are lowercased. `ManualSolarLayout.serverLimitIssue` mirrors `validateManualSolarLayout`.

The record also selects the layout for forecasting, preferring saved manual geometry when present.

**App side**

- The server owns each site's solar setup. `PWUsage/State/Solar/` holds `ServerSolarLayoutRecords`
  and its cache (reads and writes through the routes), `SolarSetupProgressModel` (server-driven
  onboarding status) and `SiteDeepHistory` (the user's load of older history). The phone keeps no
  layout record of its own. See the iOS README's "Solar setup cache".
- `PWUsage/State/Home/DashboardCoordinator+SolarLayout.swift` and `PWUsage/Views/Solar/`.

**Tests:** `Tests/PWUsageCoreTests/SolarLayout/`, with fixtures in `Fixtures/SolarLayout/` (year
fixtures are opt-in with `run-core-tests.sh --full`). Shared fixture:
`Support/ManualSolarLayoutFixtures.swift`.
