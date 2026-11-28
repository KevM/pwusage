#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public enum BillOutlook {
    /// Mirrors priceBillUsage: merge rate buckets first, then proportionally net each plan/period.
    public static func cost(_ buckets: [BillOutlookBucket]) -> Double {
        Dictionary(grouping: merged(buckets), by: \.key).values.reduce(0) { total, group in
            let imports = group.reduce(0) { $0 + max($1.netGridKwh, 0) }
            let exports = group.reduce(0) { $0 + max(-$1.netGridKwh, 0) }
            let net = imports - exports
            return total + group.reduce(0) { sum, bucket in
                if net > 0, bucket.netGridKwh > 0 {
                    return sum + bucket.netGridKwh * (net / imports) * bucket.buyRate
                }
                if net < 0, bucket.netGridKwh < 0 {
                    return sum + bucket.netGridKwh * (-net / exports) * abs(bucket.sellRate)
                }
                return sum
            }
        }
    }

    public static func merged(_ buckets: [BillOutlookBucket]) -> [BillOutlookBucket] {
        var result: [BillOutlookBucket] = []
        for bucket in buckets {
            if let index = result.firstIndex(where: {
                $0.key == bucket.key && $0.buyRate == bucket.buyRate && $0.sellRate == bucket.sellRate
            }) {
                result[index].netGridKwh += bucket.netGridKwh
            } else { result.append(bucket) }
        }
        return result
    }

    public static func point(date: Date, buckets: [BillOutlookBucket]) -> BillOutlookPoint {
        let periods = Dictionary(grouping: buckets, by: \.key).values.compactMap { group -> BillOutlookPeriod? in
            guard let first = group.first else { return nil }
            return .init(tariffName: first.tariffName, periodName: first.periodName,
                         netGridKwh: group.reduce(0) { $0 + $1.netGridKwh })
        }.sorted { $0.key < $1.key }
        return .init(date: date, buckets: buckets, complete: true, estimatedCost: cost(buckets), periods: periods)
    }

    public struct ProjectionResult: Sendable {
        public let points: [BillOutlookPoint]
        public let usesSolar: Bool
        public let usesHistory: Bool
        public static let empty = ProjectionResult(points: [], usesSolar: false, usesHistory: false)

        public init(points: [BillOutlookPoint], usesSolar: Bool, usesHistory: Bool) {
            self.points = points
            self.usesSolar = usesSolar
            self.usesHistory = usesHistory
        }
    }

    public struct Inputs: Sendable {
        public let history: BillOutlookHistory
        public let context: LoadTimingForecastEstimator.PlanningContext
        public let forecast: [SolarForecastInterval]
        public let now: Date
        public let cycleEnd: Date
        public let siteTimeZone: SiteTimeZone?

        public init(
            history: BillOutlookHistory,
            context: LoadTimingForecastEstimator.PlanningContext,
            forecast: [SolarForecastInterval],
            now: Date,
            cycleEnd: Date,
            siteTimeZone: SiteTimeZone? = nil
        ) {
            self.history = history
            self.context = context
            self.forecast = forecast
            self.now = now
            self.cycleEnd = cycleEnd
            self.siteTimeZone = siteTimeZone
        }
    }

    public static func evaluate(
        history: BillOutlookHistory,
        context: LoadTimingForecastEstimator.PlanningContext,
        forecast: [SolarForecastInterval],
        now: Date,
        cycleEnd: Date
    ) -> ProjectionResult {
        evaluate(Inputs(
            history: history,
            context: context,
            forecast: forecast,
            now: now,
            cycleEnd: cycleEnd,
            siteTimeZone: nil
        ))
    }

    public static func evaluate(_ inputs: Inputs) -> ProjectionResult {
        let history = inputs.history
        let context = inputs.context
        let forecast = inputs.forecast
        let now = inputs.now
        let cycleEnd = inputs.cycleEnd
        guard history.complete, let observed = history.points.last, observed.complete,
              observed.date == history.observedThrough, history.observedThrough <= now.addingTimeInterval(300),
              now.timeIntervalSince(
                  history.observedThrough.addingTimeInterval(-LoadTimingForecastEstimator.observedIntervalDuration)
              )
              <= (forecast.isEmpty || context.hasGridHistory
                  ? LoadTimingForecastEstimator.maximumFlatBalanceAge : LoadTimingForecastEstimator.maximumBalanceAge),
              cycleEnd > now, history.observedThrough < cycleEnd,
              observed.buckets.allSatisfy({ $0.netGridKwh.isFinite && $0.buyRate.isFinite && $0.sellRate.isFinite }),
              !history.tariffTimeline.isEmpty,
              let zone = inputs.siteTimeZone ?? TimeZone(identifier: context.timeZone).map(SiteTimeZone.init)
        else { return .empty }
        let tariffs = history.tariffTimeline
        for (index, tariff) in tariffs.enumerated() {
            guard tariff.start < tariff.end, tariff.buyRate.isFinite, tariff.sellRate.isFinite,
                  index == 0 || tariff.start >= tariffs[index - 1].end else { return .empty }
        }
        let intervals = EnergyFlowProjection.intervals(.init(
            start: history.observedThrough, end: cycleEnd, now: now,
            context: context, forecast: forecast, tariffs: tariffs.map(\.segment),
            siteTimeZone: zone
        ))
        var buckets = observed.buckets
        var points = [observed]
        for interval in intervals {
            let tariff = tariffs[interval.tariffIndex]
            buckets = merged(
                buckets + [.init(tariffName: tariff.tariffName, periodName: tariff.periodName,
                                 netGridKwh: -interval.netExportKwh, buyRate: tariff.buyRate,
                                 sellRate: tariff.sellRate)])
            if zone.startOfDay(for: interval.end) == interval.end || interval.end == intervals.last?.end {
                points.append(point(date: interval.end, buckets: buckets))
            }
        }
        // The recorded point can sit ahead of `now` while its sample is in progress; it is not a projection.
        guard !intervals.isEmpty, let last = points.last, last.date > history.observedThrough, last.date > now
        else { return .empty }
        return .init(points: points, usesSolar: intervals.contains(where: \.usesSolar),
                     usesHistory: intervals.contains { !$0.usesSolar })
    }
}
