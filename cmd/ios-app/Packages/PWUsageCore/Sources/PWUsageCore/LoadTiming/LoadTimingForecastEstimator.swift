#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif
#if canImport(Darwin)
    import Darwin
#elseif canImport(Glibc)
    import Glibc
#elseif canImport(WASILibc)
    import WASILibc
#endif

/// Compares one load against a signed billing-cycle balance using a device-local
/// solar forecast and the site's historical local-time household/battery profile.
public enum LoadTimingForecastEstimator {
    public static let maximumBalanceAge: TimeInterval = 30 * 60
    /// The forecast-free comparison uses a one-hour balance freshness window.
    public static let maximumFlatBalanceAge: TimeInterval = 60 * 60
    /// Each `EnergyData` row holds signed energy for a five-minute interval and
    /// its timestamp marks that interval's start, so the cycle balance already
    /// includes the interval beginning at `balanceSourceTime`. Projecting the
    /// baseline from that same timestamp would count the latest interval twice.
    public static let observedIntervalDuration: TimeInterval = 5 * 60
    /// How far ahead the solar forecast drives the projection; site history takes over after it.
    static let forecastWindow: TimeInterval = 7 * 86_400
    /// How far below zero a cloudy week may leave a bank a start dips into.
    public static let safetyShortfallKwh = 3.0
    /// How far each forecast interval moves from `pv_estimate` toward `pv_estimate10`
    /// in the cautious run, so the safety window as a whole is a 1-in-4 week rather
    /// than seven 1-in-10 days in a row. The weekly 25th percentile falls short of
    /// the median by z(0.25)·σ·√7, the daily 10th percentile by z(0.10)·σ, so each
    /// interval moves (0.6745 / 1.2816) / √7 ≈ 20% of the way (days taken as independent).
    static let forecastCautiousWeight = (0.6745 / 1.2816) / 7.0.squareRoot()

    /// Whether the cautious projection lets the starts dip into banks.
    public enum Safety: Codable, Equatable, Sendable {
        /// Starting now passes (and so does the recommendation).
        case nowSafe
        /// Starting now would leave this bank short; a later start passes and may cost more than now.
        case nowUnsafe(periodKey: String)
        /// No start passes; the recommendation leaves this bank least short.
        case noSafeStart(periodKey: String)
    }

    /// The cheapest start the safety rule rejected, when it is cheaper than the recommendation.
    public struct RuledOut: Codable, Equatable, Sendable {
        public let start: Date
        public let cost: Double
        /// The bank a cloudy week would leave more than `safetyShortfallKwh` short.
        public let periodKey: String

        public init(start: Date, cost: Double, periodKey: String) {
            self.start = start
            self.cost = cost
            self.periodKey = periodKey
        }
    }

    public enum UnavailableReason: String, Codable, Equatable, Sendable {
        case invalidInput
        case missingTariff
        case incompleteBalance
        case staleBalance
        case incompleteCoverage
        case incompleteContext
        case noFittingRun
        case noEnergyNeeded
    }

    public struct PlanningSlot: Codable, Equatable, Sendable {
        public let localMinute: Int
        public let homeKw: Double?
        public let batteryNetChargeKw: Double?
        /// Typical grid net export from the site's history (export positive).
        public var gridNetExportKw: Double?
        /// The cautious ("dull day") grid net export from the site's history.
        public var cautiousGridNetExportKw: Double?

        public init(
            localMinute: Int, homeKw: Double?, batteryNetChargeKw: Double?,
            gridNetExportKw: Double? = nil, cautiousGridNetExportKw: Double? = nil
        ) {
            self.localMinute = localMinute
            self.homeKw = homeKw
            self.batteryNetChargeKw = batteryNetChargeKw
            self.gridNetExportKw = gridNetExportKw
            self.cautiousGridNetExportKw = cautiousGridNetExportKw
        }
    }

    public struct PlanningContext: Codable, Equatable, Sendable {
        public let timeZone: String
        public let slots: [PlanningSlot]
        public let asOf: Date

        /// The server sent grid history (an older server sends none).
        public var hasGridHistory: Bool { slots.contains { $0.gridNetExportKw != nil } }

        public init(timeZone: String, slots: [PlanningSlot], asOf: Date) {
            self.timeZone = timeZone
            self.slots = slots
            self.asOf = asOf
        }
    }

    /// How balances move between now and the end of the projection.
    /// `.forecast` projects solar and typical household use for up to
    /// `forecastWindow`, then the site's grid history when the context carries
    /// it; without history it ends with the forecast, as before the projection
    /// reached the bill date. `.history` projects the site's grid history from
    /// now. `.flat` holds each period's balance at today's observed value, so
    /// only the job moves it.
    static func periodSwitches(in tariffs: [LoadTimingTariffSegment], after now: Date, before end: Date) -> [Date] {
        zip(tariffs, tariffs.dropFirst()).compactMap { previous, next in
            next.periodKey != previous.periodKey && next.start > now && next.start < end ? next.start : nil
        }
    }

    static let safetyAssumption =
        "A start that dips into a bank must leave it no more than 3 kWh short after a cloudy week."

    static func assumptions(for projection: Projection) -> [String] {
        let baseline: [String]
        switch projection {
        case .forecast(_, let context):
            baseline = [
                "Typical household and battery behavior follows the historical local-time profile.",
                "Battery behavior is assumed unchanged by this added load."
            ] + (context.hasGridHistory
                ? ["Solar follows your solar forecast for the next 7 days, then your last four weeks "
                    + "through the bill date.",
                    safetyAssumption]
                : [])
        case .history:
            baseline = ["Banks follow your last four weeks of grid use through the bill date.", safetyAssumption]
        case .flat:
            baseline = ["Banks are held at today's observed values; no solar or household use is projected."]
        }
        return baseline + [
            "Recommendation is the best among evaluated start times, not a continuous-time optimum.",
            "Estimated cost uses each period's current bank through the shared horizon."
        ]
    }

    private static let zeroDecimalCurrencies: Set<String> = [
        "BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF",
        "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"
    ]
    private static let threeDecimalCurrencies: Set<String> = [
        "BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"
    ]

    public static func currencyMinorUnit(_ currencyCode: String) -> Double {
        let code = currencyCode.uppercased()
        if zeroDecimalCurrencies.contains(code) { return 1 }
        if threeDecimalCurrencies.contains(code) { return 0.001 }
        return 0.01
    }

    static func unavailable(_ reason: UnavailableReason) -> Result {
        Result(comparison: nil, unavailableReason: reason)
    }

    static func loadShape(for profile: LoadProfile) -> (energy: Double, duration: TimeInterval)? {
        if profile.kind == .car {
            guard let settings = profile.carSettings,
                  let charge = LoadTimingEstimator.carChargeEstimate(settings: settings),
                  charge.wallKwh > 0, charge.durationHours > 0 else { return nil }
            return validatedLoadShape(energy: charge.wallKwh, durationHours: charge.durationHours)
        }
        guard profile.energyKwh.isFinite, profile.energyKwh > 0,
              profile.durationHours.isFinite, profile.durationHours > 0 else { return nil }
        return validatedLoadShape(energy: profile.energyKwh, durationHours: profile.durationHours)
    }

    static func validatedLoadShape(energy: Double, durationHours: Double) -> (energy: Double, duration: TimeInterval)? {
        let duration = durationHours * 3600
        let powerKw = energy / durationHours
        guard energy.isFinite, energy > 0, durationHours.isFinite, durationHours > 0,
              duration.isFinite, duration > 0, powerKw.isFinite, powerKw > 0 else { return nil }
        return (energy, duration)
    }

    static func validTariffIntervals(_ tariffs: [LoadTimingTariffSegment]) -> Bool {
        guard !tariffs.isEmpty else { return false }
        var end: Date?
        for tariff in tariffs {
            guard tariff.start.timeIntervalSince1970.isFinite, tariff.end.timeIntervalSince1970.isFinite,
                  tariff.end > tariff.start else { return false }
            if let end, tariff.start < end { return false }
            end = tariff.end
        }
        return true
    }

    static func validForecast(_ forecast: [SolarForecastInterval]) -> Bool {
        guard !forecast.isEmpty else { return false }
        var end: Date?
        for interval in forecast.sorted(by: { $0.periodStart < $1.periodStart }) {
            guard interval.periodStart.timeIntervalSince1970.isFinite,
                  interval.periodEnd.timeIntervalSince1970.isFinite,
                  interval.periodEnd > interval.periodStart, interval.powerKw.isFinite,
                  interval.powerKw >= 0 else { return false }
            if let end, interval.periodStart < end { return false }
            end = interval.periodEnd
        }
        return true
    }

    /// What the tariffs support over a projection, and why they may not.
    struct SupportedRates {
        let rates: [String: PeriodRate]
        let incompatibleBoundary: Date?
        let invalid: Bool
    }

    static func supportedRates(in tariffs: [LoadTimingTariffSegment], from source: Date,
                               before horizonEnd: Date) -> SupportedRates {
        var values: [String: PeriodRate] = [:]
        var planName: String?
        for tariff in tariffs where tariff.end > source && tariff.start < horizonEnd {
            guard !tariff.periodKey.isEmpty, tariff.buyRate.isFinite, tariff.sellRate.isFinite else {
                return SupportedRates(rates: values, incompatibleBoundary: nil, invalid: true)
            }
            if let name = tariff.tariffName {
                // The supplied balances are keyed by period name within one plan.
                if let planName, planName != name {
                    return SupportedRates(rates: values, incompatibleBoundary: tariff.start, invalid: false)
                }
                planName = name
            }
            let rate = PeriodRate(buy: tariff.buyRate, sell: tariff.sellRate)
            if let old = values[tariff.periodKey], old != rate {
                return SupportedRates(rates: values, incompatibleBoundary: tariff.start, invalid: false)
            }
            values[tariff.periodKey] = rate
        }
        return SupportedRates(rates: values, incompatibleBoundary: nil, invalid: false)
    }

    static func contiguousEnd(of forecast: [SolarForecastInterval], startingAt source: Date) -> Date {
        let intervals = forecast.sorted { $0.periodStart < $1.periodStart }
        guard let first = intervals.first(where: { $0.periodStart <= source && $0.periodEnd > source })
        else { return source }
        var end = first.periodEnd
        for interval in intervals where interval.periodStart >= end {
            guard interval.periodStart == end else { break }
            end = interval.periodEnd
        }
        return end
    }

    /// The run of back-to-back forecast intervals that contains `date`, if any.
    static func contiguousBlock(of forecast: [SolarForecastInterval],
                                containing date: Date) -> (start: Date, end: Date)? {
        let intervals = forecast.sorted { $0.periodStart < $1.periodStart }
        guard var index = intervals.firstIndex(where: { $0.periodStart <= date && $0.periodEnd > date })
        else { return nil }
        while index > 0, intervals[index - 1].periodEnd == intervals[index].periodStart { index -= 1 }
        return (intervals[index].periodStart, contiguousEnd(of: forecast, startingAt: date))
    }

    static func contiguousTariffEnd(_ tariffs: [LoadTimingTariffSegment], startingAt source: Date) -> Date {
        var end: Date?
        for tariff in tariffs where tariff.end > source {
            guard let current = end else {
                guard tariff.start <= source else { return source }
                end = tariff.end
                continue
            }
            guard tariff.start <= current else { break }
            if tariff.start == current { end = tariff.end }
        }
        return end ?? source
    }

    static func endOfTomorrow(after date: Date, siteTimeZone: SiteTimeZone) -> Date? {
        siteTimeZone.startOfDay(addingDays: 2, to: date)
    }

    static func firstContextGap(from start: Date, to end: Date, model: FlowModel) -> Date? {
        guard model.projection.projectsFlow else { return nil }
        guard start < end else { return start }
        let points = integrationBoundaries(from: start, to: end, model: model)
        guard points.count >= 2 else { return start }
        for index in 0 ..< (points.count - 1) {
            let midpoint = points[index].addingTimeInterval(points[index + 1].timeIntervalSince(points[index]) / 2)
            guard model.hasContext(at: midpoint) else { return points[index] }
        }
        return nil
    }

    static func integrationBoundaries(from start: Date, to end: Date, model: FlowModel) -> [Date] {
        model.boundaries(from: start, to: end)
    }

    static func cost(balance: Double, rate: PeriodRate) -> Double? {
        let importCost = max(-balance, 0) * rate.buy
        let exportCredit = max(balance, 0) * rate.sell
        let total = importCost - exportCredit
        guard importCost.isFinite, exportCredit.isFinite, total.isFinite else { return nil }
        return total
    }

    static func candidateStarts(now: Date, horizonEnd: Date, duration: TimeInterval,
                                model: FlowModel, tariffs: [LoadTimingTariffSegment]) -> [Date] {
        var starts: Set<Date> = [now]
        for interval in model.intervals {
            if interval.periodStart >= now && interval.periodStart < horizonEnd { starts.insert(interval.periodStart) }
            if interval.periodEnd >= now && interval.periodEnd < horizonEnd { starts.insert(interval.periodEnd) }
        }
        for tariff in tariffs {
            if tariff.start >= now && tariff.start < horizonEnd { starts.insert(tariff.start) }
            if tariff.end >= now && tariff.end < horizonEnd { starts.insert(tariff.end) }
            let before = tariff.start.addingTimeInterval(-duration)
            if before >= now && before < horizonEnd { starts.insert(before) }
            let beforeEnd = tariff.end.addingTimeInterval(-duration)
            if beforeEnd >= now && beforeEnd < horizonEnd { starts.insert(beforeEnd) }
        }
        // Use the site's wall-clock half-hour boundaries. This also covers zones
        // whose UTC offset is a quarter hour and naturally follows DST changes.
        starts.formUnion(model.clock.halfHours(after: now, before: horizonEnd))
        return starts.sorted()
    }
}
