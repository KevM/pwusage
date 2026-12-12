import Charts
import PWUsageCore
import SwiftUI

/// Battery state-of-charge chart stacked below the power chart (inspired by TRMNL),
/// sharing the same zoomed X-axis domain and drag selection. Expands to fill height when
/// the power chart is collapsed.
struct DayBatterySocChart<Overlay: View>: View {
    let model: DayChartModel
    let xDomain: ClosedRange<Date>
    let timeZone: TimeZone
    let calendar: Calendar
    let selection: DayChartSelection?
    let yAxisLabelWidth: CGFloat
    var height: CGFloat = 80
    var fillsHeight = false
    let overlay: (ChartProxy) -> Overlay

    private var runs: [EnumeratedSequence<[[DayChartSocPoint]]>.Element] {
        Array(model.socRuns().enumerated())
    }

    private var tint: Color { TodayEnergyMetric.battery.tint }

    private var spanHours: Double {
        xDomain.upperBound.timeIntervalSince(xDomain.lowerBound) / 3600
    }

    var body: some View {
        if fillsHeight {
            plot.frame(minHeight: 110, maxHeight: .infinity)
        } else {
            plot.frame(height: height)
        }
    }

    private var plot: some View {
        Chart {
            socSeries
            nowRule
            selectionMarks
        }
        .chartXScale(domain: xDomain)
        .chartYScale(domain: 0 ... 100)
        .chartPlotStyle { $0.clipped() }
        .chartXAxis { xAxisMarks }
        .chartYAxis {
            AxisMarks(position: .leading, values: [0, 50, 100]) { value in
                AxisGridLine()
                if let percent = value.as(Int.self), percent == 0 || percent == 100 || fillsHeight {
                    AxisValueLabel {
                        Text("\(percent)%")
                            .font(.caption2)
                            .lineLimit(1)
                            .fixedSize()
                            .frame(width: yAxisLabelWidth, alignment: .trailing)
                    }
                }
            }
        }
        .chartOverlay { proxy in overlay(proxy) }
        .environment(\.timeZone, timeZone)
        .environment(\.calendar, calendar)
    }

    @AxisContentBuilder private var xAxisMarks: some AxisContent {
        AxisMarks(values: .automatic(desiredCount: 3)) { _ in
            AxisGridLine()
            if spanHours <= 4 {
                AxisValueLabel(format: .dateTime.hour().minute(), anchor: .top)
            } else {
                AxisValueLabel(format: .dateTime.hour(), anchor: .top)
            }
        }
    }

    @ChartContentBuilder private var socSeries: some ChartContent {
        ForEach(runs, id: \.offset) { run in
            socRun(run.element, key: "SoC-\(run.offset)")
        }
    }

    @ChartContentBuilder private func socRun(_ samples: [DayChartSocPoint], key: String) -> some ChartContent {
        ForEach(samples, id: \.time) { sample in
            AreaMark(
                x: .value("Time", sample.time),
                yStart: .value("Floor", 0),
                yEnd: .value("Battery %", sample.percent),
                series: .value("Series", "\(key)-area")
            )
            .foregroundStyle(
                LinearGradient(
                    colors: [tint.opacity(0.22), tint.opacity(0.02)],
                    startPoint: .top,
                    endPoint: .bottom
                )
            )
            LineMark(
                x: .value("Time", sample.time),
                y: .value("Battery %", sample.percent),
                series: .value("Series", key)
            )
            .foregroundStyle(tint)
            .lineStyle(StrokeStyle(lineWidth: 2))
        }
    }

    @ChartContentBuilder private var nowRule: some ChartContent {
        if let now = model.now, xDomain.contains(now) {
            RuleMark(x: .value("Now", now))
                .foregroundStyle(.secondary.opacity(0.6))
                .lineStyle(StrokeStyle(lineWidth: 1))
        }
    }

    @ChartContentBuilder private var selectionMarks: some ChartContent {
        if let selection, xDomain.contains(selection.time) {
            RuleMark(x: .value("Selected", selection.time))
                .foregroundStyle(.primary.opacity(0.5))
                .lineStyle(StrokeStyle(lineWidth: 1))
            if let soc = selection.batterySoc {
                PointMark(x: .value("Selected", selection.time), y: .value("Battery %", soc))
                    .foregroundStyle(tint)
                    .symbolSize(36)
            }
        }
    }
}
