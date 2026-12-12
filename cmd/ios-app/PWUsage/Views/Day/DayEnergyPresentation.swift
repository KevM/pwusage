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
        /// The battery state of charge (e.g. "72%"), when recorded near that time.
        let batterySoc: String?

        init(time: String, values: [DayEnergyReadoutValue], forecast: String?, batterySoc: String? = nil) {
            self.time = time
            self.values = values
            self.forecast = forecast
            self.batterySoc = batterySoc
        }
    }

    /// The selected slot's time, each visible series' power, the forecast, and the battery level there.
    /// Grid and battery carry the tiles' arrows: ↓ import or discharge, ↑ export or charge.
    /// Stored grid is + import, battery + charge.
    static func readout(
        selection: DayChartSelection,
        timeZone: TimeZone,
        visibleSeries: Set<DayChartSeries> = Set(DayChartSeries.allCases),
        includeForecast: Bool = true,
        locale: Locale = .current
    ) -> Readout {
        let time = selection.time.formatted(
            Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, timeZone: timeZone)
        )
        let allValues: [DayEnergyReadoutValue] = selection.point.map { point in
            [
                .init(series: .solar, text: power(point.solarKw)),
                .init(series: .usage, text: power(point.loadKw)),
                .init(series: .grid, text: power(point.gridKw, downWhenPositive: true)),
                .init(series: .battery, text: power(point.batteryKw, downWhenPositive: false))
            ]
        } ?? []
        let values = allValues.filter { visibleSeries.contains($0.series) }
        let forecast = includeForecast ? selection.forecastKw.map { power($0) } : nil
        let batterySoc = selection.batterySoc.map { "\(Int($0.rounded()))%" }
        return Readout(time: time, values: values, forecast: forecast, batterySoc: batterySoc)
    }

    /// "Today: Solar 18.2 kWh, Home 24.6 kWh"
    static func accessibilitySummary(totals: DayEnergyTotals, dayLabel: String = "Today") -> String {
        "\(dayLabel): Solar \(TodayEnergyPresentation.energy(totals.solarWh / 1000)), "
            + "Home \(TodayEnergyPresentation.energy(totals.loadWh / 1000))"
    }

    /// Navigation title for the day screen: "Today", "Yesterday", or a short date.
    static func navigationTitle(
        for dayStart: Date,
        now: Date,
        timeZone: TimeZone,
        locale: Locale = .current
    ) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let todayStart = calendar.startOfDay(for: now)
        if calendar.isDate(dayStart, inSameDayAs: todayStart) { return "Today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: todayStart),
           calendar.isDate(dayStart, inSameDayAs: yesterday) {
            return "Yesterday"
        }
        let sameYear = calendar.component(.year, from: dayStart) == calendar.component(.year, from: todayStart)
        let style = sameYear
            ? Date.FormatStyle(locale: locale, timeZone: timeZone).month(.abbreviated).day()
            : Date.FormatStyle(locale: locale, timeZone: timeZone).month(.abbreviated).day().year()
        return dayStart.formatted(style)
    }

    /// Header date label above the chart: includes year when viewing a prior year.
    static func dateHeaderTitle(
        for dayStart: Date,
        now: Date,
        timeZone: TimeZone,
        locale: Locale = .current
    ) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let sameYear = calendar.component(.year, from: dayStart) == calendar.component(.year, from: now)
        let style = sameYear
            ? Date.FormatStyle(locale: locale, timeZone: timeZone).weekday(.wide).month().day()
            : Date.FormatStyle(locale: locale, timeZone: timeZone).weekday(.abbreviated).month().day().year()
        return dayStart.formatted(style)
    }

    private static func power(_ kilowatts: Double?, downWhenPositive: Bool? = nil) -> String {
        guard let kilowatts else { return missing }
        let text = abs(kilowatts).formatted(.number.precision(.fractionLength(1)).locale(Locale(identifier: "en_US")))
        guard let downWhenPositive, text != "0.0" else { return "\(text) kW" }
        let arrow = (kilowatts > 0) == downWhenPositive ? "↓" : "↑"
        return "\(arrow) \(text) kW"
    }
}
