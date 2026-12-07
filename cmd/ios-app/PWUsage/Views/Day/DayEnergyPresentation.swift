import Foundation
import PWUsageCore

/// Text for the day chart: the scrub readout and the VoiceOver summary.
/// One series' power in the scrub readout, such as Grid "↓ 1.5 kW".
struct DayEnergyReadoutValue: Equatable {
    let series: DayChartSeries
    let text: String
}

enum DayEnergyPresentation {
    private static let missing = "—"

    struct Readout: Equatable {
        let time: String
        /// Empty past the last reading, where only the forecast exists.
        let values: [DayEnergyReadoutValue]
        /// The solar forecast at that time, when one covers it.
        let forecast: String?
    }

    /// The selected slot's time, each series' power, and the forecast there. Grid and battery carry the
    /// tiles' arrows: ↓ import or discharge, ↑ export or charge. Stored grid is + import, battery + charge.
    static func readout(selection: DayChartSelection, timeZone: TimeZone, locale: Locale = .current) -> Readout {
        let time = selection.time.formatted(
            Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, timeZone: timeZone)
        )
        let values: [DayEnergyReadoutValue] = selection.point.map { point in
            [
                .init(series: .solar, text: power(point.solarKw, locale: locale)),
                .init(series: .usage, text: power(point.loadKw, locale: locale)),
                .init(series: .grid, text: power(point.gridKw, downWhenPositive: true, locale: locale)),
                .init(series: .battery, text: power(point.batteryKw, downWhenPositive: false, locale: locale))
            ]
        } ?? []
        return Readout(time: time, values: values, forecast: selection.forecastKw.map { power($0, locale: locale) })
    }

    /// "Today: Solar 18.2 kWh, Home 24.6 kWh"
    static func accessibilitySummary(totals: DayEnergyTotals) -> String {
        let solar = TodayEnergyPresentation.energy(totals.solarWh / 1000)
        let home = TodayEnergyPresentation.energy(totals.loadWh / 1000)
        return String(localized: "day.accessibilitySummary", defaultValue: "Today: Solar \(solar), Home \(home)")
    }

    private static func power(_ kilowatts: Double?, downWhenPositive: Bool? = nil,
                              locale: Locale = .current) -> String {
        guard let kilowatts else { return missing }
        let magnitude = abs(kilowatts)
        let text = String(localized: "day.power.kilowatts",
                          defaultValue: "\(magnitude, format: .number.precision(.fractionLength(1))) kW",
                          locale: locale)
        // No arrow at zero: compare the rounded magnitude, as the formatted "0.0" check did.
        guard let downWhenPositive, (magnitude * 10).rounded() != 0 else { return text }
        let arrow = (kilowatts > 0) == downWhenPositive ? "↓" : "↑"
        return "\(arrow) \(text)"
    }
}
