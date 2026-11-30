import Foundation
@testable import PWUsage
import PWUsageCore

extension SiteHistoryStatus {
    /// The tests' shorthand: `storedDays` typed by `dayTypes`, as the server's presentation would
    /// list them.
    init(
        scope: SolarForecastSiteScope, onboarding: Onboarding?, throttledUntil: Date? = nil,
        result: DetectedSolarLayout? = nil, homeLocation: SolarHomeLocation? = nil,
        storedDays: [String], dayTypes: [String: SolarDayType] = [:], isRevealOwed: Bool = false
    ) {
        self.init(
            scope: scope, onboarding: onboarding, throttledUntil: throttledUntil, result: result,
            homeLocation: homeLocation, days: storedDays.map { Day(day: $0, type: dayTypes[$0]) },
            wedge: nil, isRevealOwed: isRevealOwed)
    }
}
