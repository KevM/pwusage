import Foundation

/// The power series the day chart can draw.
public enum DayChartSeries: String, CaseIterable, Hashable, Sendable {
    case solar = "Solar"
    case usage = "Home"
    case grid = "Grid"
    case battery = "Battery"

    public func kilowatts(_ point: DayChartPoint) -> Double? {
        switch self {
        case .solar: point.solarKw
        case .usage: point.loadKw
        case .grid: point.gridKw
        case .battery: point.batteryKw
        }
    }
}
