import Foundation
import PWUsageCore

enum LoadTimingPresentation {
    struct RecommendationMessage: Equatable {
        let title: String
        let detail: String
    }

    static let noResponseRecommendationMessage = RecommendationMessage(
        title: "Recommendation unavailable",
        detail: "The latest refresh failed and no saved bill data is available, "
            + "so no recommendation or job estimates can be shown."
    )
    static func sourceTimeSummary(_ energyDataThrough: Date?, timeZone: String) -> String {
        let time = energyDataThrough.map {
            DashboardPresentation.date($0, timeZoneIdentifier: timeZone,
                                       dateStyle: .medium, timeStyle: .short)
        } ?? "unavailable"
        return "Energy usage through \(time)"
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
        return isUnavailable ? "Refresh unavailable · \(freshness.lowercased())" : freshness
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
