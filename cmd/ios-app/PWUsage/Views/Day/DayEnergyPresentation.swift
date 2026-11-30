import Foundation
import PWUsageCore

/// Text for the day chart: the scrub readout and the VoiceOver summary.
enum DayEnergyPresentation {
    private static let missing = "—"

    /// "10:05 AM · Solar 3.0 kW · Usage 2.0 kW · Grid −0.5 kW · Battery 0.4 kW"
    static func readout(point: DayChartPoint, timeZone: TimeZone, locale: Locale = .current) -> String {
        let time = point.time.formatted(
            Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, timeZone: timeZone)
        )
        return [
            time,
            "Solar \(power(point.solarKw))",
            "Usage \(power(point.loadKw))",
            "Grid \(power(point.gridKw))",
            "Battery \(power(point.batteryKw))"
        ].joined(separator: " · ")
    }

    /// "Today: Solar 18.2 kWh, Usage 24.6 kWh"
    static func accessibilitySummary(totals: DayEnergyTotals) -> String {
        "Today: Solar \(TodayEnergyPresentation.energy(totals.solarWh / 1000)), "
            + "Usage \(TodayEnergyPresentation.energy(totals.loadWh / 1000))"
    }

    private static func power(_ kilowatts: Double?) -> String {
        guard let kilowatts else { return missing }
        let text = abs(kilowatts).formatted(.number.precision(.fractionLength(1)).locale(Locale(identifier: "en_US")))
        let isNegative = kilowatts < 0 && text != "0.0"
        return "\(isNegative ? "−" : "")\(text) kW"
    }
}
