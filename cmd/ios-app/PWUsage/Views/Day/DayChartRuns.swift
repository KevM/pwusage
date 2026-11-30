import Foundation
import PWUsageCore

/// One reading of a series: its slot time and power.
struct DayChartSample: Equatable {
    let time: Date
    let kilowatts: Double
}

/// Splits a series into runs of consecutive readings, so a missing slot leaves a gap
/// in the chart instead of a line drawn straight across it.
enum DayChartRuns {
    static func split(_ points: [DayChartPoint], value: (DayChartPoint) -> Double?) -> [[DayChartSample]] {
        var runs: [[DayChartSample]] = []
        var current: [DayChartSample] = []
        for point in points {
            if let kilowatts = value(point) {
                current.append(DayChartSample(time: point.time, kilowatts: kilowatts))
            } else if !current.isEmpty {
                runs.append(current)
                current = []
            }
        }
        if !current.isEmpty { runs.append(current) }
        return runs
    }
}
