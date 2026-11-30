import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// What the status, presentation and banner make of a reveal the server says is owed.
@MainActor
@Suite("Solar System reveal")
struct SolarSystemRevealTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site")
    private let home = SolarHomeLocation(latitude: 43.39, longitude: -87.87, source: .device)
    private let now = Date(timeIntervalSince1970: 1_793_642_400)
    private func result(
        _ status: DetectedSolarLayout.Status = .detected, confidence: String = "medium"
    ) -> DetectedSolarLayout {
        let plane = DetectedSolarLayout.Plane(azimuth: 202, tilt: 22, dcKwp: 8.8, effectiveKw: 8.8,
                                              azimuthRange90: [195, 210], tiltRange90: [20, 24])
        return DetectedSolarLayout(status: status, confidence: status == .detected ? confidence : nil,
                                   reasons: [], planes: status == .detected ? [plane] : [], acClipKw: nil,
                                   historyDays: 90, clearDays: 20, firstDay: nil, lastDay: nil)
    }

    // MARK: - Status and presentation

    private func status(
        result: DetectedSolarLayout?, owed: Bool, phase: SiteHistoryStatus.Onboarding.Phase = .active
    ) -> SiteHistoryStatus {
        SiteHistoryStatus(
            scope: scope, onboarding: .init(phase: phase, nextAttemptAt: nil), throttledUntil: nil,
            result: result, homeLocation: home,
            storedDays: ["2026-11-01"], isRevealOwed: owed)
    }

    @Test func anOwedRevealKeepsTheBannerUpInEveryFoundPhase() {
        for confidence in ["medium", "high"] {
            let found = status(result: result(confidence: confidence), owed: true)
            #expect(SiteHistoryPresentation(status: found, now: now).showsBanner)
        }
        let finished = status(result: result(), owed: true, phase: .finished(.reachedOneYear))
        #expect(SiteHistoryPresentation(status: finished, now: now).showsBanner)
        let paused = status(result: result(), owed: true, phase: .paused(.reconnectTesla))
        #expect(SiteHistoryPresentation(status: paused, now: now).showsBanner)
    }

    @Test func acknowledgingHidesTheBanner() {
        let seen = status(result: result(), owed: false)
        #expect(!SiteHistoryPresentation(status: seen, now: now).showsBanner)
    }

    @Test func nothingIsOwedWithoutALayoutToShow() {
        let hidden = status(result: nil, owed: true, phase: .finished(.reachedOneYear))
        #expect(!hidden.isRevealOwed)
        #expect(!SiteHistoryPresentation(status: hidden, now: now).showsBanner)
    }

    @Test func theBannerSaysWhatWasFound() {
        let found = status(result: result(), owed: true)
        let presentation = SiteHistoryPresentation(status: found, now: now)
        let model = SolarSystemBannerModel(presentation: presentation, status: found)
        #expect(model.mode == .found)
        #expect(model.title == "Found your solar system")
        #expect(model.inlineTitle == "Solar system found")
        #expect(model.detailText == "8.8 kW · facing south-southwest")
        #expect(model.wedgeCenter == 202)
        #expect(model.accessibilityLabel.hasPrefix("Found your solar system. Solar system: 8.8 kilowatts"))
    }

    @Test func aStillLoadingSiteWithoutAnOwedRevealKeepsTheLoadingBanner() {
        let loading = status(result: nil, owed: false)
        let presentation = SiteHistoryPresentation(status: loading, now: now)
        #expect(SolarSystemBannerModel(presentation: presentation, status: loading).mode == .loading)
    }
}
