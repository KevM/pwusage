import Foundation

/// One stretch of the day under a single rate period, such as Peak from 4 PM to 9 PM.
public struct DayChartRateBand: Equatable, Sendable {
    public let start: Date
    public let end: Date
    public let period: TariffPeriodName

    public init(start: Date, end: Date, period: TariffPeriodName) {
        self.start = start
        self.end = end
        self.period = period
    }
}

/// Splits a day into rate period bands for the day chart's background.
public enum DayChartRateBands {
    private static let slotSeconds: TimeInterval = 300

    /// Samples `period` at every 5-minute slot from `start` to `end` and merges runs of the same
    /// period. A slot with no period (no plan covers it) ends the band and leaves a gap.
    public static func bands(
        from start: Date, to end: Date, period: (Date) -> TariffPeriodName?
    ) -> [DayChartRateBand] {
        var bands: [DayChartRateBand] = []
        var current: (start: Date, period: TariffPeriodName)?
        var slot = start
        while slot < end {
            let name = period(slot)
            if name != current?.period {
                if let current { bands.append(.init(start: current.start, end: slot, period: current.period)) }
                current = name.map { (slot, $0) }
            }
            slot = slot.addingTimeInterval(slotSeconds)
        }
        if let current { bands.append(.init(start: current.start, end: end, period: current.period)) }
        return bands
    }
}
