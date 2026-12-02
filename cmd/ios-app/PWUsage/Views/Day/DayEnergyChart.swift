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

    /// The totals tile's symbol, for the filter menu.
    var symbol: String {
        switch self {
        case .solar: "sun.max.fill"
        case .usage: "house.fill"
        case .grid: "powerplug"
        case .battery: "battery.100percent"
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
    /// What the filter menu leaves on. The Home preview ignores it.
    var visibility = DayChartVisibility()
    /// Takes all the height it is offered (a phone in landscape) instead of a fixed 240 points.
    var fillsHeight = false
    @State private var selectedTime: Date?
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var series: [DayChartSeries] {
        compact ? [.solar, .usage] : DayChartSeries.allCases.filter(visibility.isVisible)
    }

    private var showsForecast: Bool { compact || visibility.showsForecast }

    /// A phone in landscape has width to spare and little height, so the callout takes one row.
    private var isSingleRowCallout: Bool { verticalSizeClass == .compact }

    private var selection: DayChartSelection? {
        guard !compact, let selectedTime else { return nil }
        return model.selection(at: selectedTime)
    }

    /// Fits the drawn lines only, so a hidden grid or battery swing doesn't flatten the rest.
    private var yDomain: ClosedRange<Double> {
        DayChartVisibility.yDomain(of: model, series: series, showsForecast: showsForecast)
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
        VStack(alignment: .leading, spacing: Self.calloutSpacing) {
            if !compact { calloutRoom }
            chart
                .frame(minHeight: compact ? 96 : 160, idealHeight: compact ? 96 : 240,
                       maxHeight: compact ? 96 : (fillsHeight ? .infinity : 240))
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: visibility)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(DayEnergyPresentation.accessibilitySummary(totals: model.totals))
    }

    /// The gap between the plot and the callout above it.
    private static let calloutSpacing: CGFloat = 8

    /// Room above the plot as tall as the callout at its largest, so a scrub never moves the chart. The
    /// legend fills it until a scrub starts; the callout (a selection annotation) then draws over it.
    private var calloutRoom: some View {
        ZStack(alignment: .bottomLeading) {
            DayChartCallout(readout: DayChartCallout.placeholder, isSingleRow: isSingleRowCallout).hidden()
            DayChartLegend(series: series, showsForecast: showsForecast, showsHint: !isSingleRowCallout)
                .opacity(selection == nil ? 1 : 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The readout trimmed to what is drawn.
    private func visibleReadout(_ selection: DayChartSelection) -> DayEnergyPresentation.Readout {
        let full = DayEnergyPresentation.readout(selection: selection, timeZone: timeZone)
        return .init(time: full.time, values: full.values.filter { series.contains($0.series) },
                     forecast: showsForecast ? full.forecast : nil)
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
        series.contains(.solar) && series.contains(.usage) ? runs(of: { $0.solarCoveredKw }) : []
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
        ForEach(showsForecast ? model.forecast : [], id: \.time) { point in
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
                // Above the plot, in the room `calloutRoom` keeps, and slid sideways to stay on the card.
                .annotation(position: .top, alignment: .center, spacing: Self.calloutSpacing,
                            overflowResolution: .init(x: .fit(to: .chart), y: .disabled)) {
                    DayChartCallout(readout: visibleReadout(selection), isSingleRow: isSingleRowCallout)
                }
        }
    }
}
