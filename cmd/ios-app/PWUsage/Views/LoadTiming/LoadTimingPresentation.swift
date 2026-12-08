import Foundation
import PWUsageCore

enum LoadTimingPresentation {
    struct RecommendationMessage: Equatable {
        let title: String
        let detail: String
    }

    static var noResponseRecommendationMessage: RecommendationMessage {
        RecommendationMessage(
            title: String(localized: "loadTiming.recommendation.unavailable.title",
                          defaultValue: "Recommendation unavailable"),
            detail: String(localized: "loadTiming.recommendation.unavailable.detail",
                           defaultValue: """
                           The latest refresh failed and no saved bill data is available, \
                           so no recommendation or job estimates can be shown.
                           """))
    }

    /// "Model Y · 30% → 80%": the car's name, charge now and charge target, shown exactly as saved.
    static func carSummary(_ profile: LoadProfile) -> String? {
        guard profile.kind == .car, let settings = profile.carSettings else { return nil }
        let name = profile.name
        let current = percent(settings.initialStateOfCharge)
        let target = percent(settings.targetStateOfCharge)
        return String(localized: "loadTiming.carSummary",
                      defaultValue: "\(name) · \(current) → \(target)")
    }

    static func carSummaryAccessibilityLabel(_ profile: LoadProfile) -> String? {
        guard profile.kind == .car, let settings = profile.carSettings else { return nil }
        let name = profile.name
        let current = settings.initialStateOfCharge
        let target = settings.targetStateOfCharge
        return String(localized: "loadTiming.carSummaryAccessibility",
                      defaultValue: """
                      \(name), charge now \
                      \(current, format: .number.precision(.fractionLength(0))) percent, \
                      charging to \(target, format: .number.precision(.fractionLength(0))) percent
                      """)
    }

    private static func percent(_ value: Double) -> String {
        let number = value.formatted(.number.precision(.fractionLength(0)))
        return "\(number)%"
    }

    static func profileChipTitle(_ profile: LoadProfile) -> String {
        let name = profile.name
        if profile.kind == .car, let settings = profile.carSettings,
           let estimate = LoadTimingEstimator.carChargeEstimate(settings: settings) {
            let batteryKwh = estimate.batteryKwh
            return String(localized: "loadTiming.profileChip.carTitle",
                          defaultValue: """
                          \(name) · \
                          \(batteryKwh, format: .number.precision(.fractionLength(0 ... 1))) kWh battery
                          """)
        }
        let energyKwh = profile.energyKwh
        return String(localized: "loadTiming.profileChip.title",
                      defaultValue: """
                      \(name) · \(energyKwh, format: .number.precision(.fractionLength(0 ... 1))) kWh
                      """)
    }

    static func profileChipAccessibilityLabel(_ profile: LoadProfile) -> String {
        let name = profile.name
        if profile.kind == .car, let settings = profile.carSettings,
           let estimate = LoadTimingEstimator.carChargeEstimate(settings: settings) {
            let batteryKwh = estimate.batteryKwh
            let wallKwh = estimate.wallKwh
            if settings.chargingLevel == .level1 {
                return String(localized: "loadTiming.profileChipAccessibility.carLevel1",
                              defaultValue: """
                              \(name), \
                              \(batteryKwh, format: .number.precision(.fractionLength(0 ... 1))) \
                              kilowatt-hours to the battery, about \
                              \(wallKwh, format: .number.precision(.fractionLength(0 ... 1))) \
                              kilowatt-hours from the wall, Level 1
                              """)
            }
            return String(localized: "loadTiming.profileChipAccessibility.carLevel2",
                          defaultValue: """
                          \(name), \
                          \(batteryKwh, format: .number.precision(.fractionLength(0 ... 1))) \
                          kilowatt-hours to the battery, about \
                          \(wallKwh, format: .number.precision(.fractionLength(0 ... 1))) \
                          kilowatt-hours from the wall, Level 2
                          """)
        }
        let energyKwh = profile.energyKwh
        let durationHours = profile.durationHours
        return String(localized: "loadTiming.profileChipAccessibility.standard",
                      defaultValue: """
                      \(name), \
                      \(energyKwh, format: .number.precision(.fractionLength(0 ... 1))) \
                      kilowatt-hours, \
                      \(durationHours, format: .number.precision(.fractionLength(0 ... 1))) hours
                      """)
    }

    static func sourceTimeSummary(_ energyDataThrough: Date?, timeZone: String) -> String {
        guard let energyDataThrough else {
            return String(localized: "loadTiming.sourceTime.unavailable",
                          defaultValue: "Energy usage through unavailable")
        }
        let time = DashboardPresentation.date(energyDataThrough, timeZoneIdentifier: timeZone,
                                              dateStyle: .medium, timeStyle: .short)
        return String(localized: "loadTiming.sourceTime.through",
                      defaultValue: "Energy usage through \(time)")
    }

    /// One hour is deliberate, so the verdict and this label age out on the same
    /// tick. It is *not* the same policy as
    /// `LoadTimingForecastEstimator.Projection.maximumBalanceAge` (30 minutes for
    /// a forecast without grid history), which gates whether a forecast may be
    /// produced at all: a forecast that policy already rejects can keep being
    /// described here for up to another 30 minutes. The two are separate on
    /// purpose — one is "can we still trust the basic estimate", the other is
    /// "may we forecast".
    static func sourceStatus(isUnavailable: Bool, energyDataThrough: Date?, now: Date = .now) -> String {
        let freshness = DashboardPresentation.freshness(energyDataThrough, now: now, staleAfter: 60 * 60)
        guard isUnavailable else { return freshness }
        let fragment = DashboardPresentation.freshnessLowercaseFragment(
            energyDataThrough, now: now, staleAfter: 60 * 60)
        return String(localized: "loadTiming.sourceStatus.refreshUnavailable",
                      defaultValue: "Refresh unavailable · \(fragment)")
    }

    /// A minute timeline's date is the start of the minute, earlier than a source
    /// fetched since; measuring from the later of it and the real clock keeps that
    /// source from reading as in the future until the next tick.
    static func sourceStatus(
        isUnavailable: Bool,
        energyDataThrough: Date?,
        timelineDate: Date,
        clock: Date = .now
    ) -> String {
        sourceStatus(isUnavailable: isUnavailable, energyDataThrough: energyDataThrough, now: max(timelineDate, clock))
    }
}
