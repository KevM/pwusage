#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// How the clear-day pass sorted one stored site-local day.
public enum SolarDayType: String, Codable, Equatable, Sendable {
    case clear
    case cloudy
    /// Stored, but nothing produced after the night baseline is removed.
    case noProduction = "none"
}

/// The clear-day pass's answer: every stored site-local day (`yyyy-MM-dd`) with its type.
public struct SolarDayClassification: Equatable, Sendable {
    public let days: [String: SolarDayType]

    public init(days: [String: SolarDayType]) {
        self.days = days
    }

    public var clearDays: Int { days.values.count { $0 == .clear } }
    public var producingDays: Int { days.values.count { $0 != .noProduction } }
}

/// What a detection result says about importing more history.
public enum SolarLayoutHistoryOutlook: String, Codable, Equatable, Sendable {
    /// The forecast can use the layout.
    case usable
    /// The result is limited by the amount or clarity of the history.
    case moreHistoryMayHelp
    /// More history is unlikely to change the result: a location, data or model problem.
    case needsOtherAction
}

extension SolarLayoutDetector {
    /// Site-local days with any production after the night baseline is removed: the days the
    /// detector counts against `minHistoryDays`.
    static func producingDays(in series: LayoutSeries) -> [String] {
        Set(series.points.filter { $0.powerKw > 0 }.map(\.localDay)).sorted()
    }

    /// Whether importing more history may improve `result`. More days add clear days and narrow the
    /// bootstrap's azimuth range; they do not fix a location mismatch, a tilt at the model's limit,
    /// daylight-free production or a failed fit.
    public static func historyOutlook(_ result: DetectedSolarLayout) -> SolarLayoutHistoryOutlook {
        if forecastLayout(result, detectedAt: .distantPast) != nil { return .usable }
        switch result.shortfall {
        case .fewProducingDays, .fewClearSamples, .fewUsableClearDays: return .moreHistoryMayHelp
        case .noDaylightProduction, .noPlaneFit: return .needsOtherAction
        case nil: break
        }
        switch result.status {
        case .notEnoughHistory:
            return .moreHistoryMayHelp
        case .failed, .detected:
            return .needsOtherAction
        case .lowConfidence:
            if result.reasons.contains("location-mismatch") { return .needsOtherAction }
            let historyLimited = ["few-clear-days", "azimuth-uncertain"].contains(where: result.reasons.contains)
            return historyLimited ? .moreHistoryMayHelp : .needsOtherAction
        }
    }
}
