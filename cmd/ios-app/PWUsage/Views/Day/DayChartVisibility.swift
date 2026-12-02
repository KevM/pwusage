import Foundation
import PWUsageCore

/// Which lines the day chart draws. A tap on a totals tile toggles its line. Holding tiles shows only
/// the held lines, and they stay that way once the last finger lifts; several can be held at once with
/// more than one finger. Holding the one line already shown alone brings every line back.
struct DayChartVisibility: Equatable {
    private(set) var shown = Set(DayChartSeries.allCases)
    /// Tiles held down right now.
    private var held: Set<DayChartSeries> = []
    /// Every tile held since the first finger went down; it becomes `shown` when the last one lifts.
    private var selection: Set<DayChartSeries> = []

    var visible: Set<DayChartSeries> { selection.isEmpty ? shown : selection }

    func isVisible(_ series: DayChartSeries) -> Bool { visible.contains(series) }

    mutating func toggle(_ series: DayChartSeries) {
        if shown.remove(series) == nil { shown.insert(series) }
    }

    mutating func hold(_ series: DayChartSeries) {
        held.insert(series)
        selection.insert(series)
    }

    mutating func release(_ series: DayChartSeries) {
        held.remove(series)
        guard held.isEmpty, !selection.isEmpty else { return }
        shown = selection == shown ? Set(DayChartSeries.allCases) : selection
        selection = []
    }

    /// Keeps only `series` on: a hold without the gesture, for VoiceOver.
    mutating func showOnly(_ series: DayChartSeries) { shown = [series] }

    /// The Y range that fits `series` (and the forecast, which rides with solar), from 0 or the lowest
    /// reading up to the highest with 10% headroom, never shorter than 1 kW.
    static func yDomain(of model: DayChartModel, series: [DayChartSeries]) -> ClosedRange<Double> {
        let readings = model.points.flatMap { point in series.compactMap { $0.kilowatts(point) } }
        let forecast = series.contains(.solar) ? model.forecast.map(\.powerKw) : []
        let values = readings + forecast
        return min(0, values.min() ?? 0) ... max(1, values.max() ?? 1) * 1.1
    }
}

extension DayChartSeries {
    /// The line behind a totals tile.
    init(_ metric: TodayEnergyMetric) {
        switch metric {
        case .home: self = .usage
        case .solar: self = .solar
        case .grid: self = .grid
        case .battery: self = .battery
        }
    }
}
