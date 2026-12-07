import Foundation
import PWUsageCore

extension SolarSeason {
    /// The season's name with an initial capital, localized. PWUsageCore's `capitalizedName`
    /// stays English for its own finding titles; display surfaces use this.
    var localizedCapitalizedName: String {
        switch self {
        case .winter:
            return String(localized: "solar.health.season.winter", defaultValue: "Winter")
        case .spring:
            return String(localized: "solar.health.season.spring", defaultValue: "Spring")
        case .summer:
            return String(localized: "solar.health.season.summer", defaultValue: "Summer")
        case .autumn:
            return String(localized: "solar.health.season.autumn", defaultValue: "Autumn")
        }
    }
}
