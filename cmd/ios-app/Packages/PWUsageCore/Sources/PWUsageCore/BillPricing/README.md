# BillPricing

Everything that prices a bill or edits a rate plan without touching the UI:

- **Pricing**: billing cycles, the rate period resolver, shared pricing for Savings and Wasm, today's
  TOU-netted cost projection (`TodayCostCalculator`), and Bill Outlook projections and shifts. The
  server builds the cycle bill; the app no longer assembles one.
- **Rate plans**: the timeline cache, tariff timeline validation, drafts and their write requests,
  the rate plan history guide's walk-back, fixed comparison pairing and staging, Rate Plans polling
  and scroll targets.
- **Contracts**: tariff writes, public utility plans, Tesla Sync, rate plan reviews and selection
  (including 409 conflicts), AI handoff.

**App side**

- `PWUsage/Models/Bill/`: presentation, copy, formatting and the observable editor and review models.
- `PWUsage/State/Home/DashboardCoordinator+Bill.swift`: fetches and caches the server bill.
- `PWUsage/Networking/PWUsageAPI+Tariffs.swift` and `+RatePlanSelection.swift`: transport.
- `PWUsage/Views/Bill/`: the screens.

**Tests:** `Tests/PWUsageCoreTests/BillPricing/`. `Fixtures/BillPricing/` holds server-generated
timelines and flows that billing cycle, Savings and timeline tests read. Shared fixtures: `Support/TariffTimelineFixture.swift` and
`Support/RatePlanResponseFixture.swift`.
