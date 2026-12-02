import Foundation
import PWUsageCore

/// What the day chart draws: each line and the solar forecast, all on by default. The filter menu
/// changes it.
struct DayChartVisibility: Equatable {
    private(set) var hidden: Set<DayChartSeries> = []
    var showsForecast = true

    var visible: Set<DayChartSeries> { Set(DayChartSeries.allCases).subtracting(hidden) }

    var isFiltered: Bool { !hidden.isEmpty || !showsForecast }

    func isVisible(_ series: DayChartSeries) -> Bool { !hidden.contains(series) }

    mutating func toggle(_ series: DayChartSeries) {
        if hidden.remove(series) == nil { hidden.insert(series) }
    }

    mutating func showAll() { self = Self() }

    /// The Y range that fits `series` and, when shown, the forecast: from 0 or the lowest reading up to
    /// the highest with 10% headroom, never shorter than 1 kW.
    static func yDomain(of model: DayChartModel, series: [DayChartSeries],
                        showsForecast: Bool) -> ClosedRange<Double> {
        let readings = model.points.flatMap { point in series.compactMap { $0.kilowatts(point) } }
        let forecast = showsForecast ? model.forecast.map(\.powerKw) : []
        let values = readings + forecast
        return min(0, values.min() ?? 0) ... max(1, values.max() ?? 1) * 1.1
    }
}
