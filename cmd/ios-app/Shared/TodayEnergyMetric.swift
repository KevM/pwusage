import Foundation

enum TodayEnergyMetric: String, CaseIterable, Codable, Sendable {
    case home, solar, grid, battery

    var index: Int {
        switch self {
        case .home: 0
        case .solar: 1
        case .grid: 2
        case .battery: 3
        }
    }

    /// The widget picker's name for the metric; the same words as the tile titles.
    var title: String {
        switch self {
        case .home:
            String(localized: "shared.todayEnergy.tile.home", defaultValue: "Home")
        case .solar:
            String(localized: "shared.todayEnergy.tile.solar", defaultValue: "Solar")
        case .grid:
            String(localized: "shared.todayEnergy.tile.grid", defaultValue: "Grid")
        case .battery:
            String(localized: "shared.todayEnergy.tile.battery", defaultValue: "Battery")
        }
    }
}
