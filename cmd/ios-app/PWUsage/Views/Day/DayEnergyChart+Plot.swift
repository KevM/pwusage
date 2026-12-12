import Charts
import PWUsageCore
import SwiftUI

extension DayEnergyChart {
    @ViewBuilder var chart: some View {
        if compact {
            // Any chart gesture, even selection bound to nothing, swallows the tap meant for the Home link.
            plot.chartXAxis(.hidden).chartYAxis(.hidden).allowsHitTesting(false)
        } else {
            plot
                .chartXAxis { xAxisMarks }
                .chartYAxis {
                    AxisMarks(position: .leading) { value in
                        AxisGridLine()
                        AxisValueLabel {
                            if let kilowatts = value.as(Double.self) {
                                Text(kilowatts, format: .number.precision(.fractionLength(0 ... 1)))
                                    .font(.caption2)
                                    .lineLimit(1)
                                    .fixedSize()
                                    .frame(width: Self.yAxisLabelWidth, alignment: .trailing)
                            }
                        }
                    }
                }
                .chartOverlay { proxy in chartInteractionOverlay(proxy) }
        }
    }

    @AxisContentBuilder private var xAxisMarks: some AxisContent {
        AxisMarks(values: .automatic(desiredCount: 3)) { _ in
            AxisGridLine()
            if !showSocChart {
                if spanHours <= 4 {
                    AxisValueLabel(format: .dateTime.hour().minute(), anchor: .top)
                } else {
                    AxisValueLabel(format: .dateTime.hour(), anchor: .top)
                }
            }
        }
    }

    private var plot: some View {
        Chart {
            rateBandMarks
            if showCoveredArea { coveredArea }
            seriesLines
            if showForecastLine { forecastLine }
            nowRule
            selectionRule
        }
        .chartXScale(domain: activeXDomain)
        .chartYScale(domain: yDomain)
        .chartPlotStyle { $0.clipped() }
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

    /// Bands clipped to the active axis; a band narrower than 16% of the visible window drops its name.
    private var visibleRateBands: [DayChartRateBand] {
        rateBands.compactMap { band in
            let start = max(band.start, activeXDomain.lowerBound)
            let end = min(band.end, activeXDomain.upperBound)
            return start < end ? DayChartRateBand(start: start, end: end, period: band.period) : nil
        }
    }

    @ChartContentBuilder private var rateBandMarks: some ChartContent {
        let minLabelSeconds = max(1800, activeXDomain.upperBound.timeIntervalSince(activeXDomain.lowerBound) * 0.16)
        ForEach(visibleRateBands, id: \.start) { (band: DayChartRateBand) in
            RectangleMark(xStart: .value("Start", band.start), xEnd: .value("End", band.end))
                .foregroundStyle(Color.primary.opacity(Self.rateShade(band.period)))
                .annotation(position: .overlay, alignment: .top, spacing: 2) {
                    if !compact, band.end.timeIntervalSince(band.start) >= minLabelSeconds {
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
        if let now = model.now, activeXDomain.contains(now) {
            RuleMark(x: .value("Now", now))
                .foregroundStyle(.secondary.opacity(0.6))
                .lineStyle(StrokeStyle(lineWidth: 1))
        }
    }

    @ChartContentBuilder private var selectionRule: some ChartContent {
        if let selection, activeXDomain.contains(selection.time) {
            RuleMark(x: .value("Selected", selection.time))
                .foregroundStyle(.primary.opacity(0.5))
                .lineStyle(StrokeStyle(lineWidth: 1))
        }
    }
}
