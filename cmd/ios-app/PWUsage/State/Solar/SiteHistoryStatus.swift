import Foundation
import PWUsageCore

/// What the phone holds for a site, besides its onboarding progress.
struct SiteHistoryStoredState: Equatable, Sendable {
    var result: DetectedSolarLayout?
    var location: SolarHomeLocation?
    /// Site-local days holding any reading.
    var days: [String] = []
    var isRevealOwed = false
}

/// The server's onboarding progress and solar setup for one site, as the Solar System screen and
/// banner show it. Every count and day comes from the server's presentation, so the phone never
/// works them out from its own history.
struct SiteHistoryStatus: Equatable, Sendable {
    enum LocationState: Equatable, Sendable {
        case none
        /// Seeded from a ZIP code or town.
        case estimated
        case exact
    }

    /// A stored day; `type` is nil until a clear-day pass has sorted it.
    struct Day: Equatable, Sendable {
        let day: String
        let type: SolarDayType?
    }

    enum Wedge: Equatable, Sendable {
        /// No fit yet: the width only reflects the clear-day count.
        case stylized(clearDays: Int)
        /// The largest plane's 90% azimuth range.
        case fitted(azimuthRange90: [Double])
    }

    typealias Onboarding = SiteHistoryOnboardingState

    /// Day counts, when they come from somewhere other than the day list itself.
    struct Counts: Equatable, Sendable {
        let downloaded: Int
        let producing: Int
        let clear: Int
    }

    let scope: SolarForecastSiteScope
    /// Nil until the server has started onboarding the site.
    let onboarding: Onboarding?
    /// The account's Tesla retry deadline, possibly already past.
    let throttledUntil: Date?
    /// The stored detection result, and its layout when the forecast can use it.
    let result: DetectedSolarLayout?
    let layout: SolarLayout?
    let location: LocationState
    let latitude: Double?
    /// Stored days with any reading, oldest first.
    let days: [Day]
    let downloadedDays: Int
    let producingDays: Int
    let clearDays: Int
    let wedge: Wedge
    /// Nobody has seen the found layout yet; never true without a layout to show.
    private(set) var isRevealOwed: Bool

    /// `counts` default to the day list's; `wedge` defaults to the result's largest plane, or a
    /// stylized wedge without one.
    init(
        scope: SolarForecastSiteScope, onboarding: Onboarding?, throttledUntil: Date? = nil,
        result: DetectedSolarLayout? = nil, homeLocation: SolarHomeLocation? = nil, days: [Day] = [],
        counts: Counts? = nil, wedge: Wedge? = nil, isRevealOwed: Bool = false
    ) {
        self.scope = scope
        self.onboarding = onboarding
        self.throttledUntil = throttledUntil
        self.result = result
        layout = result.flatMap { SolarLayoutDetector.forecastLayout($0, detectedAt: .distantPast) }
        location = switch homeLocation?.source {
        case nil: .none
        case .estimated: .estimated
        default: .exact
        }
        self.isRevealOwed = isRevealOwed && layout != nil
        latitude = homeLocation?.latitude
        self.days = days.sorted { $0.day < $1.day }
        downloadedDays = counts?.downloaded ?? days.count
        producingDays = counts?.producing ?? days.count { $0.type == .clear || $0.type == .cloudy }
        let clearDays = counts?.clear ?? days.count { $0.type == .clear }
        self.clearDays = clearDays
        if let wedge {
            self.wedge = wedge
        } else if let largest = result?.planes.max(by: { $0.effectiveKw < $1.effectiveKw }) {
            self.wedge = .fitted(azimuthRange90: largest.azimuthRange90)
        } else {
            self.wedge = .stylized(clearDays: clearDays)
        }
    }

    /// The server's body for `scope`: days, counts and wedge from its presentation, result and
    /// location from its layout row.
    init(scope: SolarForecastSiteScope, server: ServerSolarSystem, siteID: String, calendar: Calendar) {
        let presentation = server.presentation
        let record = server.solarLayout.map { SolarLayoutRecord(server: $0, siteID: siteID, calendar: calendar) }
        self.init(
            scope: scope,
            onboarding: server.onboarding.map(Onboarding.init(server:)),
            throttledUntil: presentation.teslaRetryAfter,
            result: record?.result,
            homeLocation: record?.location,
            days: presentation.days.map { Day(day: $0.day, type: $0.type) },
            counts: Counts(
                downloaded: presentation.downloadedDays, producing: presentation.producingDays,
                clear: presentation.clearDays),
            wedge: presentation.wedgeAzimuthRange90.map { .fitted(azimuthRange90: $0) }
                ?? .stylized(clearDays: presentation.clearDays),
            isRevealOwed: presentation.revealOwed
        )
    }

    var hasUsableLayout: Bool { layout != nil }

    /// Whether history is still loading for a site without a usable layout. A site that has one
    /// only loads quietly, which is not worth announcing.
    var isLoadingForForecasting: Bool {
        onboarding?.phase == .active && !hasUsableLayout
    }

    /// This status with the reveal owed or not, still never without a layout to show.
    func revealing(_ owed: Bool) -> SiteHistoryStatus {
        var copy = self
        copy.isRevealOwed = owed && layout != nil
        return copy
    }
}

/// The server's onboarding row, reduced to what the screens say. Top level only to stay within the
/// nesting limit; read it as `SiteHistoryStatus.Onboarding`.
struct SiteHistoryOnboardingState: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        case active
        case paused(ServerOnboardingRow.PauseReason)
        case finished(ServerOnboardingRow.FinishReason)
    }

    let phase: Phase
    let nextAttemptAt: Date?

    init(phase: Phase, nextAttemptAt: Date?) {
        self.phase = phase
        self.nextAttemptAt = nextAttemptAt
    }

    /// `running` is a slice in progress: still active. A status this build does not know is treated as
    /// active too, so the screens keep following the server rather than claiming it finished.
    init(server row: ServerOnboardingRow) {
        phase = switch row.status {
        case .active, .running, .unknown: .active
        case .paused: .paused(row.pauseReason ?? .reconnectTesla)
        case .finished: .finished(row.finishReason ?? .unknown)
        }
        nextAttemptAt = row.nextAttemptAt
    }
}
