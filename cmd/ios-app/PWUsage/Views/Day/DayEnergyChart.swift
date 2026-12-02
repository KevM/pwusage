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
/// forecast and a "now" rule. `compact` is the Home preview: solar, usage and forecast only, with no axes,
/// readout or gestures, so a tap reaches the link around it.
struct DayEnergyChart: View {
    let model: DayChartModel
    let timeZone: TimeZone
    var compact = false
    /// Rate periods shaded behind the lines, with their names. The Home preview leaves them out.
    var rateBands: [DayChartRateBand] = []
    /// The lines the totals tiles leave on. The Home preview ignores it.
    var visibleSeries = Set(DayChartSeries.allCases)
    @State private var selectedTime: Date?

    private var series: [DayChartSeries] {
        compact ? [.solar, .usage] : DayChartSeries.allCases.filter(visibleSeries.contains)
    }

    private var showsSolar: Bool { series.contains(.solar) }

    private var selection: DayChartSelection? {
        guard !compact, let selectedTime else { return nil }
        return model.selection(at: selectedTime)
    }

    /// Fits the drawn lines only, so a hidden grid or battery swing doesn't flatten the rest.
    private var yDomain: ClosedRange<Double> { DayChartVisibility.yDomain(of: model, series: series) }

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
        Group {
            if let selection {
                readout(visibleReadout(selection))
            }
        }
        // Room for the readout even before a drag, so the chart doesn't jump when one starts.
        .frame(maxWidth: .infinity, minHeight: 40, alignment: .topLeading)
    }

    /// The readout trimmed to the drawn lines; the forecast rides with solar.
    private func visibleReadout(_ selection: DayChartSelection) -> DayEnergyPresentation.Readout {
        let full = DayEnergyPresentation.readout(selection: selection, timeZone: timeZone)
        return .init(time: full.time, values: full.values.filter { series.contains($0.series) },
                     forecast: showsSolar ? full.forecast : nil)
    }

    /// One line when it fits (iPad, landscape); otherwise the time and forecast above the values, which
    /// fall back to a 2x2 grid.
    private func readout(_ readout: DayEnergyPresentation.Readout) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                readoutHeading(readout)
                readoutValues(readout.values)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 12) { readoutHeading(readout) }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { readoutValues(readout.values) }
                    Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 2) {
                        GridRow { readoutValues(Array(readout.values.prefix(2))) }
                        GridRow { readoutValues(Array(readout.values.dropFirst(2))) }
                    }
                }
            }
        }
        .font(.caption.monospacedDigit())
    }

    @ViewBuilder private func readoutHeading(_ readout: DayEnergyPresentation.Readout) -> some View {
        Text(readout.time).font(.caption.weight(.semibold))
        if let forecast = readout.forecast {
            HStack(spacing: 4) {
                Circle().fill(DayChartSeries.solar.color.opacity(0.5)).frame(width: 6, height: 6)
                Text("Forecast").foregroundStyle(.secondary)
                Text(forecast)
            }
            .lineLimit(1)
            .fixedSize()
        }
    }

    private func readoutValues(_ values: [DayEnergyReadoutValue]) -> some View {
        ForEach(values, id: \.series) { value in
            HStack(spacing: 4) {
                Circle().fill(value.series.color).frame(width: 6, height: 6)
                Text(value.series.rawValue).foregroundStyle(.secondary)
                Text(value.text)
            }
            .lineLimit(1)
            .fixedSize()
        }
    }

    @ViewBuilder private var chart: some View {
        if compact {
            // Any chart gesture, even selection bound to nothing, swallows the tap meant for the Home link.
            plot.chartXAxis(.hidden).chartYAxis(.hidden).allowsHitTesting(false)
        } else {
            plot
                .chartXSelection(value: $selectedTime)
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
            if !compact { rateBandMarks }
            coveredArea
            seriesLines
            forecastLine
            nowRule
            selectionRule
        }
        .chartXScale(domain: model.dayStart ... model.axisEnd)
        .chartYScale(domain: yDomain)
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

    /// Bands clipped to the axis; a band narrower than an hour and a half drops its name.
    private var visibleRateBands: [DayChartRateBand] {
        rateBands.compactMap { band in
            let start = max(band.start, model.dayStart)
            let end = min(band.end, model.axisEnd)
            return start < end ? DayChartRateBand(start: start, end: end, period: band.period) : nil
        }
    }

    @ChartContentBuilder private var rateBandMarks: some ChartContent {
        ForEach(visibleRateBands, id: \.start) { (band: DayChartRateBand) in
            RectangleMark(xStart: .value("Start", band.start), xEnd: .value("End", band.end))
                .foregroundStyle(Color.primary.opacity(Self.rateShade(band.period)))
                .annotation(position: .overlay, alignment: .top, spacing: 2) {
                    if band.end.timeIntervalSince(band.start) >= 5400 {
                        Text(band.period.displayName)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .opacity(0.8)
                    }
                }
        }
    }

    /// Pricier periods shade darker, so peak stands out and off-peak stays nearly clear.
    private static func rateShade(_ period: TariffPeriodName) -> Double {
        switch period {
        case .onPeak: 0.035
        case .partialPeak: 0.02
        case .offPeak: 0.008
        case .superOffPeak: 0
        }
    }

    /// Only with both solar and usage drawn: alone, the shading has no line to sit under.
    private var coveredRuns: [EnumeratedSequence<[[DayChartSample]]>.Element] {
        showsSolar && series.contains(.usage) ? runs(of: { $0.solarCoveredKw }) : []
    }

    @ChartContentBuilder private var coveredArea: some ChartContent {
        ForEach(coveredRuns, id: \.offset) { run in
            ForEach(run.element, id: \.time) { sample in
                AreaMark(x: .value("Time", sample.time), y: .value("kW", sample.kilowatts),
                         series: .value("Series", "Covered-\(run.offset)"))
                    .foregroundStyle(DayChartSeries.solar.color.opacity(0.22))
            }
        }
    }

    @ChartContentBuilder private var forecastLine: some ChartContent {
        ForEach(showsSolar ? model.forecast : [], id: \.time) { point in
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
        if let selection {
            RuleMark(x: .value("Selected", selection.time))
                .foregroundStyle(.primary.opacity(0.5))
                .lineStyle(StrokeStyle(lineWidth: 1))
        }
    }
}
