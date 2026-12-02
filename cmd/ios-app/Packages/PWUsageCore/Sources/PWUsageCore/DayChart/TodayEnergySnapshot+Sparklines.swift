import Foundation

extension TodayEnergySnapshot {
    /// Day-so-far sparklines for the widget tiles, built the same way as the app's Today so far card.
    /// Empty unless the stored flow day is today's.
    public var sparklines: PowerSparklines {
        guard let flowDay, flowDay.day == energy.localDate else { return .empty }
        return PowerSparklines.daySoFar(day: flowDay, solarForecast: solarForecast ?? [])
    }

    /// True when the flow day is missing, belongs to another day, or ends before the energy source's
    /// last reading, so the sparklines would stop short of the tile's figures.
    public var flowDayIsBehind: Bool {
        guard let flowDay, flowDay.day == energy.localDate else { return true }
        guard let through = energy.energyDataThrough else { return false }
        guard let lastReadingEnd = flowDay.lastReadingEnd else { return true }
        return lastReadingEnd < through
    }
}
