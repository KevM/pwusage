import Charts
import PWUsageCore
import SwiftUI

/// The lines the day chart can draw. Colors are the app's data colors (`TodayEnergyMetric.tint`).
enum DayChartSeries: String, CaseIterable {
    case solar = "Solar"
    case usage = "Home"
    case grid = "Grid"
    case battery = "Battery"

    var color: Color {
        switch self {
        case .solar: TodayEnergyMetric.solar.tint
        case .usage: TodayEnergyMetric.home.tint
        case .grid: TodayEnergyMetric.grid.tint
        case .battery: TodayEnergyMetric.battery.tint
        }
    }

    var lineStyle: StrokeStyle {
        self == .battery ? StrokeStyle(lineWidth: 2, dash: [5, 3]) : StrokeStyle(lineWidth: 2)
    }

    func kilowatts(_ point: DayChartPoint) -> Double? {
        switch self {
        case .solar: point.solarKw
        case .usage: point.loadKw
        case .grid: point.gridKw
        case .battery: point.batteryKw
        }
    }
}

/// One day of flows: solar, usage, grid and battery power, the part of usage solar covers, today's
/// forecast and a "now" rule. `compact` is the Home preview: solar and usage only, no axes or readout.
struct DayEnergyChart: View {
    let model: DayChartModel
    let timeZone: TimeZone
    var compact = false
    @State private var selectedTime: Date?

    private var series: [DayChartSeries] { compact ? [.solar, .usage] : DayChartSeries.allCases }

    private var selectedPoint: DayChartPoint? {
        guard !compact, let selectedTime else { return nil }
        return model.point(nearest: selectedTime)
    }

    /// The preview draws solar and usage only, so grid and battery swings must not stretch its scale.
    private var yDomain: ClosedRange<Double> {
        guard compact else { return model.yDomain }
        let peak = model.points.flatMap { [$0.solarKw, $0.loadKw] }.compactMap(\.self).max() ?? 0
        return 0 ... max(1, peak) * 1.1
    }

    private func runs(of value: (DayChartPoint) -> Double?) -> [EnumeratedSequence<[[DayChartSample]]>.Element] {
        Array(DayChartRuns.split(model.points, value: value).enumerated())
    }

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !compact { header }
            chart
                .frame(height: compact ? 96 : 240)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(DayEnergyPresentation.accessibilitySummary(totals: model.totals))
    }

    @ViewBuilder private var header: some View {
        if let selectedPoint {
            Text(DayEnergyPresentation.readout(point: selectedPoint, timeZone: timeZone))
                .font(.footnote.monospacedDigit())
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(minHeight: 34, alignment: .topLeading)
        } else {
            legend.frame(minHeight: 34, alignment: .topLeading)
        }
    }

    private var legend: some View {
        HStack(spacing: 12) {
            ForEach(series, id: \.self) { series in
                Label {
                    Text(series.rawValue)
                } icon: {
                    Capsule().fill(series.color).frame(width: 14, height: 4)
                }
                .font(.caption)
            }
            if !model.forecast.isEmpty {
                Label {
                    Text("Forecast")
                } icon: {
                    Capsule().fill(DayChartSeries.solar.color.opacity(0.6)).frame(width: 14, height: 4)
                }
                .font(.caption)
            }
        }
        .foregroundStyle(.secondary)
    }

    @ViewBuilder private var chart: some View {
        if compact {
            plot.chartXAxis(.hidden).chartYAxis(.hidden)
        } else {
            plot
                .chartXAxis {
                    AxisMarks(values: .stride(by: .hour, count: 3, calendar: calendar)) { _ in
                        AxisGridLine()
                        AxisValueLabel(format: .dateTime.hour(), anchor: .top)
                    }
                }
                .chartYAxis {
                    AxisMarks(position: .leading) { value in
                        AxisGridLine()
                        AxisValueLabel {
                            if let kilowatts = value.as(Double.self) {
                                Text(kilowatts, format: .number.precision(.fractionLength(0 ... 1)))
                            }
                        }
                    }
                }
        }
    }

    private var plot: some View {
        Chart {
            coveredArea
            seriesLines
            if !compact { forecastLine }
            nowRule
            selectionRule
        }
        .chartXScale(domain: model.dayStart ... model.axisEnd)
        .chartYScale(domain: yDomain)
        .chartXSelection(value: compact ? .constant(nil) : $selectedTime)
        .environment(\.timeZone, timeZone)
        .environment(\.calendar, calendar)
    }

    // Split into small builders: one nested expression timed out the type checker on CI.
    @ChartContentBuilder private var seriesLines: some ChartContent {
        ForEach(series, id: \.self) { (line: DayChartSeries) in
            seriesRuns(line)
        }
    }

    @ChartContentBuilder private func seriesRuns(_ line: DayChartSeries) -> some ChartContent {
        ForEach(runs(of: line.kilowatts), id: \.offset) { (run: EnumeratedSequence<[[DayChartSample]]>.Element) in
            seriesRun(line, samples: run.element, key: "\(line.rawValue)-\(run.offset)")
        }
    }

    @ChartContentBuilder private func seriesRun(
        _ line: DayChartSeries, samples: [DayChartSample], key: String
    ) -> some ChartContent {
        ForEach(samples, id: \.time) { (sample: DayChartSample) in
            LineMark(x: .value("Time", sample.time), y: .value("kW", sample.kilowatts),
                     series: .value("Series", key))
                .foregroundStyle(line.color)
                .lineStyle(line.lineStyle)
        }
    }

    @ChartContentBuilder private var coveredArea: some ChartContent {
        ForEach(runs(of: { $0.solarCoveredKw }), id: \.offset) { run in
            ForEach(run.element, id: \.time) { sample in
                AreaMark(x: .value("Time", sample.time), y: .value("kW", sample.kilowatts),
                         series: .value("Series", "Covered-\(run.offset)"))
                    .foregroundStyle(DayChartSeries.solar.color.opacity(0.22))
            }
        }
    }

    @ChartContentBuilder private var forecastLine: some ChartContent {
        ForEach(model.forecast, id: \.time) { point in
            LineMark(x: .value("Time", point.time), y: .value("kW", point.powerKw),
                     series: .value("Series", "Forecast"))
                .foregroundStyle(DayChartSeries.solar.color.opacity(0.6))
                .lineStyle(StrokeStyle(lineWidth: 2, dash: [1, 4]))
        }
    }

    @ChartContentBuilder private var nowRule: some ChartContent {
        if let now = model.now {
            RuleMark(x: .value("Now", now))
                .foregroundStyle(.secondary.opacity(0.6))
                .lineStyle(StrokeStyle(lineWidth: 1))
        }
    }

    @ChartContentBuilder private var selectionRule: some ChartContent {
        if let selectedPoint {
            RuleMark(x: .value("Selected", selectedPoint.time))
                .foregroundStyle(.primary.opacity(0.5))
                .lineStyle(StrokeStyle(lineWidth: 1))
        }
    }
}
