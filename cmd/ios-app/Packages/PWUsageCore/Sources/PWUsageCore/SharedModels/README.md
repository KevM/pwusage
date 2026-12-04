# SharedModels

Wire contracts and value types more than one domain or target uses:

- The live power contract (`MobileLiveContract.swift`: `MobileLivePowerResponse` for `/api/site/[id]/power`,
  `MobileHistoryRefreshStatus`, `ActiveLoadTiming` and `Period`). It is the client half of
  `cmd/next-app/src/lib/mobile-dashboard-contract.ts`: change both in the same PR.
- Solar analysis snapshots (`SolarAnalysisSnapshot.swift`), the client half of
  `cmd/next-app/src/lib/solar-analysis-contract.ts` and its Wasm results.
- Site, bill and planning context contracts, and `MobileContractDecoder` (build one per response).
- `PWUsageAPIError` and `AppUpdateRequirement` (HTTP 426 minimum-version gate payload).
- Tariff timeline and metadata DTOs, site day-record and backfill contracts (`SiteDaysResponse`, `SiteDaysFill`,
  `SiteTodayRefreshResponse`),
  settled-year day files (`SiteDayYearFiles.swift`, the client half of
  `cmd/next-app/src/lib/day-year-files-contract.ts`) and the `Gzip` inflater they need (Apple platforms only),
  energy flow days, `TodayEnergySummary`, day totals, Bill Outlook, load timing timeline models, and
  `SiteTimeZone` (DST-aware time zone math shared across Apple and Wasm builds).
  Load timing segments carry the billing tariff name when the server supplies it. Older cached
  timelines without that field still decode.
- Today's Energy snapshot (the widget's data, with its local `SiteDayRecord` projection, flow day, and solar forecast
  for the sparklines), `SiteStoreSnapshot` (per-site persisted primitives for the App Group `SiteStore`), and cost,
  the TRMNL device and screen contract, and the Connections contract (AI apps and integration tokens from
  `/api/oauth/grants`).

**App side**

- `PWUsage/Networking/`: transport and the API protocols.
- `Shared/`: `SiteStore` and the widget's snapshot store (app group, file protection), layout and presentation.

**Tests:** `Tests/PWUsageCoreTests/SharedModels/`.
