import Charts
import PWUsageCore
import SwiftUI

/// Monthly fitted capacity and current-year daily clear-day ratios.
struct SolarHealthTrendView: View {
    let report: SolarHealthReport

    var body: some View {
        List {
            if !report.changeOverTime.years.isEmpty {
                yearlySection
            }
            if !report.changeOverTime.months.isEmpty {
                monthlyChartSection
            }
            if !report.dailyRatios.isEmpty {
                dailyChartSection
            }
        }
        .navigationTitle("Capacity & Ratio Trend")
        .inlineNavigationTitle()
    }

    private var yearlySection: some View {
        Section("By Year") {
            ForEach(report.changeOverTime.years) { entry in
                yearlyRow(for: entry)
            }
        }
    }

    @ViewBuilder
    private func yearlyRow(for entry: SolarHealthYearEntry) -> some View {
        if let baseline = report.baseline {
            LabeledContent(String(entry.year), value: yearlyValue(for: entry, baseline: baseline))
                .foregroundStyle(baseline.isBeforeWindow(year: entry.year) ? .secondary : .primary)
        } else {
            LabeledContent(String(entry.year), value: yearlyValue(for: entry, baseline: nil))
        }
    }

    private func yearlyValue(for entry: SolarHealthYearEntry, baseline: SolarHealthBaseline?) -> String {
        guard let baseline else {
            return String(
                localized: "solar.health.trend.yearlyNoBaseline",
                defaultValue: """
                \(entry.factor * 100, format: .number.precision(.fractionLength(0)))% · \
                \(entry.clearDays, format: .number.grouping(.never)) clear days
                """)
        }
        switch baseline.label {
        case .asNew:
            return String(
                localized: "solar.health.trend.yearlyAsNew",
                defaultValue: """
                \(baseline.relative(entry.factor) * 100, format: .number.precision(.fractionLength(0)))% \
                of new · \(entry.clearDays, format: .number.grouping(.never)) clear days
                """)
        case let .firstYear(year):
            return String(
                localized: "solar.health.trend.yearlyFirstYear",
                defaultValue: """
                \(baseline.relative(entry.factor) * 100, format: .number.precision(.fractionLength(0)))% \
                of \(year, format: .number.grouping(.never)) · \
                \(entry.clearDays, format: .number.grouping(.never)) clear days
                """)
        }
    }

    private var monthlyChartSection: some View {
        Section("Monthly Capacity") {
            Chart(report.changeOverTime.months) { entry in
                PointMark(
                    x: .value("Month", monthDate(year: entry.year, month: entry.month)),
                    y: .value("Capacity", monthlyYValue(for: entry)))
                    .foregroundStyle(monthlyPointColor(for: entry))
                LineMark(
                    x: .value("Month", monthDate(year: entry.year, month: entry.month)),
                    y: .value("Capacity", monthlyYValue(for: entry)))
                    .foregroundStyle(Color.emphasis.opacity(0.6))
            }
            .chartYScale(domain: .automatic(includesZero: false))
            .chartYAxisLabel(monthlyYAxisLabel)
            .frame(height: 180)
            .padding(.vertical, 4)
        }
    }

    private func monthlyYValue(for entry: SolarHealthMonthEntry) -> Double {
        let factor = report.baseline?.relative(entry.factor) ?? entry.factor
        return factor * 100
    }

    private func monthlyPointColor(for entry: SolarHealthMonthEntry) -> Color {
        guard let baseline = report.baseline else { return Color.emphasis }
        let stamp = SolarHealthMonthStamp(year: entry.year, month: entry.month)
        return baseline.isBeforeWindow(stamp) ? Color.secondary : Color.emphasis
    }

    private var monthlyYAxisLabel: String {
        guard let baseline = report.baseline else { return "%" }
        switch baseline.label {
        case .asNew:
            return String(localized: "solar.health.trend.axisPercentOfNew", defaultValue: "% of new")
        case let .firstYear(year):
            return String(localized: "solar.health.trend.axisPercentOfYear",
                          defaultValue: "% of \(year, format: .number.grouping(.never))")
        }
    }

    private var dailyChartSection: some View {
        Section("Current Year Clear-Day Ratio") {
            Chart(report.dailyRatios, id: \.day) { entry in
                PointMark(
                    x: .value("Day", entry.day),
                    y: .value("Ratio", entry.ratio * 100))
                    .foregroundStyle(Color.orange)
            }
            .chartXAxis(.hidden)
            .chartYScale(domain: .automatic(includesZero: false))
            .chartYAxisLabel("%")
            .frame(height: 180)
            .padding(.vertical, 4)
        }
    }

    private func monthDate(year: Int, month: Int) -> Date {
        Calendar(identifier: .gregorian).date(from: DateComponents(year: year, month: month, day: 15)) ?? .now
    }
}
