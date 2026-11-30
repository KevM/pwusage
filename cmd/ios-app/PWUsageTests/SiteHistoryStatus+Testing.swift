import Foundation
@testable import PWUsage
import PWUsageCore

extension SiteHistoryStatus {
    /// The tests' shorthand: `storedDays` typed by `ledger`, as the server's presentation would
    /// list them, with the wedge from the ledger's checkpoint when there is no result to fit.
    init(
        scope: SolarForecastSiteScope, onboarding: Onboarding?, throttledUntil: Date? = nil,
        result: DetectedSolarLayout? = nil, homeLocation: SolarHomeLocation? = nil,
        storedDays: [String], ledger: SiteHistoryDayLedger? = nil, isRevealOwed: Bool = false
    ) {
        let types = ledger?.dayTypes ?? [:]
        let checkpoint = result?.planes.isEmpty == false ? nil : ledger?.checkpoint?.azimuthRange90
        self.init(
            scope: scope, onboarding: onboarding, throttledUntil: throttledUntil, result: result,
            homeLocation: homeLocation, days: storedDays.map { Day(day: $0, type: types[$0]) },
            wedge: checkpoint.map { .fitted(azimuthRange90: $0) }, isRevealOwed: isRevealOwed)
    }
}
