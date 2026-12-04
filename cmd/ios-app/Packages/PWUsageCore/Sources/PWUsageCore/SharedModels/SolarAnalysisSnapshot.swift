import Foundation

public struct SolarAnalysisResponse: Decodable, Sendable {
    public let snapshot: SolarAnalysisSnapshot?
}

public struct SolarAnalysisSnapshot: Codable, Equatable, Sendable {
    public enum SavingsUnavailable: String, Codable, Sendable {
        case noHistory = "no_history"
        case noRatePlan = "no_rate_plan"
        case noFixedComparisonPlan = "no_fixed_comparison_plan"
        case repricing
    }

    public enum HealthUnavailable: String, Codable, Sendable {
        case noHistory = "no_history"
        case noLocation = "no_location"
        case noLayout = "no_layout"
    }

    public enum HistoryCoverage: String, Codable, Sendable {
        case complete
        case loading
        case reconnect
        case partial
    }

    public struct Savings: Codable, Equatable, Sendable {
        public let cycle: SavingsFigures
        /// The bounds of the billing cycle used to calculate `cycle`.
        public let cycleStart: Date?
        public let cycleEnd: Date?
        public let year: SavingsFigures
        public let lifetime: SavingsFigures
        public let firstStoredDay: Date?
        public let batteryStartDay: String?
        public let payback: PaybackResult?
    }

    public struct Health: Codable, Equatable, Sendable {
        /// Older snapshots have the web summary only, until the next scheduled refresh.
        public let report: SolarHealthReport?
        public let inspection: SolarHealthInspection?
    }

    public let computedAt: Date
    public let historyFrom: String?
    public let historyThrough: String?
    public let historyCoverage: HistoryCoverage?
    public let weatherFrom: String?
    public let weatherThrough: String?
    public let weatherComplete: Bool?
    public let currency: String
    public let savings: Savings?
    public let savingsUnavailable: SavingsUnavailable?
    public let solarHealth: Health?
    public let solarHealthUnavailable: HealthUnavailable?

    public static func decoder() -> JSONDecoder {
        let decoder = MobileContractDecoder.make()
        if case .custom(let decodeTimestamp) = decoder.dateDecodingStrategy {
            decoder.dateDecodingStrategy = .custom { decoder in
                // The HTTP envelope uses ISO 8601. Wasm encodes dates in Unix seconds.
                let container = try decoder.singleValueContainer()
                if let seconds = try? container.decode(Double.self) {
                    return Date(timeIntervalSince1970: seconds)
                }
                return try decodeTimestamp(decoder)
            }
        }
        decoder.nonConformingFloatDecodingStrategy = .convertFromString(
            positiveInfinity: "Infinity", negativeInfinity: "-Infinity", nan: "NaN"
        )
        return decoder
    }
}
