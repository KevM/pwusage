import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Older-history behavior is in `SiteDeepHistoryTests` and `SiteDeepHistoryModelTests`.
@MainActor
@Suite("Site history lifecycle")
struct SiteHistoryLifecycleTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")

    @Test func activatingFollowsTheSiteAndStoppingForgetsIt() async throws {
        let lifecycle = SiteHistoryLifecycle()
        lifecycle.activate(scope: scope)
        #expect(lifecycle.lastScope == scope)
        await lifecycle.deactivate()
        #expect(lifecycle.lastScope == scope)
        lifecycle.stop()
        #expect(lifecycle.lastScope == nil)
    }

    /// The on-device detection and onboarding tasks are gone; only the forecast refresh remains.
    @Test func onlyTheForecastRefreshIsPermitted() throws {
        let info = Bundle.main
        let permitted = try #require(
            info.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])
        #expect(permitted == [BackgroundSolarForecastRefresh.identifier])
        let modes = try #require(info.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String])
        #expect(!modes.contains("processing"))
    }
}
