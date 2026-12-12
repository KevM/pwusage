import Charts
import PWUsageCore
import SwiftUI

extension DayChartSeries {
    var color: Color {
        switch self {
        case .solar: TodayEnergyMetric.solar.tint
        case .usage: TodayEnergyMetric.home.tint
        case .grid: TodayEnergyMetric.grid.tint
        case .battery: TodayEnergyMetric.battery.tint
        }
    }

    var lineStyle: StrokeStyle {
        StrokeStyle(lineWidth: 2)
    }
}

/// Live horizontal swipe callbacks from the chart plot so the parent screen can track the finger and animate days.
struct DaySwipeCallbacks {
    let onChanged: (CGFloat) -> Void
    let onEnded: (Int) -> Void
}

enum ChartDragMode {
    case undecided
    case scrubbing
    case swipingDay
    case panning
}

/// One day of flows: solar, usage, grid and battery power, the part of usage solar covers, today's
/// forecast, a "now" rule, pinch-to-zoom, directional-lock swipe/scrub, and collapsible Energy + Battery SoC plots.
/// `compact` is the Home preview: solar, usage and forecast only, with no axes, readout or gestures,
/// so a tap reaches the link around it.
struct DayEnergyChart: View {
    static let yAxisLabelWidth: CGFloat = 34

    let model: DayChartModel
    let timeZone: TimeZone
    var compact = false
    /// Rate periods shaded behind the lines, with their names. The Home preview leaves them out.
    var rateBands: [DayChartRateBand] = []
    var dayLabel = "Today"
    var filter: Binding<DayChartFilter> = .constant(.all)
    var isPowerExpanded: Binding<Bool> = .constant(true)
    var isSocExpanded: Binding<Bool> = .constant(true)
    var showsHeaderBar = true
    var fillsHeight = false
    var socHeight: CGFloat = 80
    var externalSelectedTime: Binding<Date?>?
    var externalVisibleRange: Binding<ClosedRange<Date>?>?
    var swipe: DaySwipeCallbacks?

    @State var localSelectedTime: Date?
    @State var localVisibleRange: ClosedRange<Date>?
    @State var pinchBaseRange: ClosedRange<Date>?
    @State var panBaseRange: ClosedRange<Date>?
    @State var dragStartedAt: Date?
    @State var dragMode: ChartDragMode = .undecided

    var selectedTime: Date? {
        get { externalSelectedTime?.wrappedValue ?? localSelectedTime }
        nonmutating set {
            if let externalSelectedTime {
                externalSelectedTime.wrappedValue = newValue
            } else {
                localSelectedTime = newValue
            }
        }
    }

    var visibleRange: ClosedRange<Date>? {
        get { externalVisibleRange?.wrappedValue ?? localVisibleRange }
        nonmutating set {
            if let externalVisibleRange {
                externalVisibleRange.wrappedValue = newValue
            } else {
                localVisibleRange = newValue
            }
        }
    }

    private var activeFilter: DayChartFilter { filter.wrappedValue }
    var fullXDomain: ClosedRange<Date> { model.dayStart ... model.axisEnd }
    var activeXDomain: ClosedRange<Date> { compact ? fullXDomain : (visibleRange ?? fullXDomain) }
    var isZoomed: Bool { visibleRange != nil }
    var spanHours: Double { activeXDomain.upperBound.timeIntervalSince(activeXDomain.lowerBound) / 3600 }

    var series: [DayChartSeries] {
        compact ? DayChartSeries.allCases : DayChartSeries.allCases.filter { activeFilter.visibleSeries.contains($0) }
    }

    var showCoveredArea: Bool {
        compact || (activeFilter.visibleSeries.contains(.solar) && activeFilter.visibleSeries.contains(.usage))
    }

    var showForecastLine: Bool { compact || activeFilter.showsSolarForecast }
    private var hasSocDisclosure: Bool { !compact && model.hasBatterySoc }
    private var showPowerChart: Bool { compact || !hasSocDisclosure || isPowerExpanded.wrappedValue }
    var showSocChart: Bool { hasSocDisclosure && isSocExpanded.wrappedValue }

    var selection: DayChartSelection? {
        guard !compact, let selectedTime else { return nil }
        return model.selection(at: selectedTime)
    }

    private var socDisplayPercent: String? {
        if let selected = selection?.batterySoc {
            return "\(Int(selected.rounded()))%"
        }
        if let latest = model.points.last(where: { $0.batterySoc != nil })?.batterySoc {
            return "\(Int(latest.rounded()))%"
        }
        return nil
    }

    /// Full chart scales to whichever series are toggled on; preview matches all series.
    var yDomain: ClosedRange<Double> {
        if compact { return model.yDomain }
        return model.yDomain(for: activeFilter.visibleSeries, includeForecast: activeFilter.showsSolarForecast)
    }

    func runs(of value: (DayChartPoint) -> Double?) -> [EnumeratedSequence<[[DayChartSample]]>.Element] {
        Array(DayChartRuns.split(model.points, value: value).enumerated())
    }

    var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !compact, showsHeaderBar { headerBar }
            chartSection
        }
        .onChange(of: model.dayStart) { _, _ in
            selectedTime = nil
            visibleRange = nil
            pinchBaseRange = nil
            panBaseRange = nil
            dragStartedAt = nil
            dragMode = .undecided
        }
        .accessibilityElement(children: compact ? .ignore : .contain)
        .accessibilityLabel(DayEnergyPresentation.accessibilitySummary(totals: model.totals, dayLabel: dayLabel))
    }

    @ViewBuilder private var chartSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            if hasSocDisclosure {
                disclosureRow(title: "Energy", detail: "kW", expanded: showPowerChart) {
                    togglePowerExpanded()
                }
            }
            if showPowerChart {
                powerPlotFrame
                    .transition(.opacity)
            }
            if hasSocDisclosure {
                Divider()
                    .padding(.top, showPowerChart ? 8 : 2)
                disclosureRow(
                    title: "Battery",
                    detail: socDisplayPercent,
                    detailColor: TodayEnergyMetric.battery.tint,
                    expanded: showSocChart
                ) {
                    toggleSocExpanded()
                }
                if showSocChart {
                    DayBatterySocChart(
                        model: model,
                        xDomain: activeXDomain,
                        timeZone: timeZone,
                        calendar: calendar,
                        selection: selection,
                        yAxisLabelWidth: Self.yAxisLabelWidth,
                        height: socHeight,
                        fillsHeight: fillsHeight && !showPowerChart,
                        overlay: chartInteractionOverlay
                    )
                    .transition(.opacity)
                }
            }
        }
        .gesture(compact ? nil : magnifyGesture)
    }

    @ViewBuilder private var powerPlotFrame: some View {
        if compact {
            chart.frame(height: 96)
        } else if fillsHeight {
            chart.frame(minHeight: 110, maxHeight: .infinity)
        } else {
            chart.frame(height: 260)
        }
    }

    private func togglePowerExpanded() {
        withAnimation(.snappy(duration: 0.24)) {
            if isPowerExpanded.wrappedValue, !isSocExpanded.wrappedValue {
                isSocExpanded.wrappedValue = true
            }
            isPowerExpanded.wrappedValue.toggle()
        }
    }

    private func toggleSocExpanded() {
        withAnimation(.snappy(duration: 0.24)) {
            if isSocExpanded.wrappedValue, !isPowerExpanded.wrappedValue {
                isPowerExpanded.wrappedValue = true
            }
            isSocExpanded.wrappedValue.toggle()
        }
    }

    private func disclosureRow(
        title: String,
        detail: String?,
        detailColor: Color = .secondary,
        expanded: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 12)
                Text(title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer()
                if let detail {
                    Text(detail)
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(detailColor)
                }
            }
            .padding(.top, 4)
            .padding(.bottom, expanded ? 6 : 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title) chart")
        .accessibilityValue(expanded ? "Expanded" : "Collapsed")
    }

    /// Fixed-height bar above the chart so scrubbing never shifts the plot vertically.
    /// `Color.clear` keeps the ZStack non-empty so SwiftUI never collapses the frame to zero.
    private var headerBar: some View {
        ZStack(alignment: .leading) {
            Color.clear
            if let selection {
                readout(DayEnergyPresentation.readout(
                    selection: selection,
                    timeZone: timeZone,
                    visibleSeries: activeFilter.visibleSeries,
                    includeForecast: activeFilter.showsSolarForecast
                ))
            } else if isZoomed {
                zoomedHeader
            }
        }
        .frame(maxWidth: .infinity, minHeight: 36, maxHeight: 36, alignment: .leading)
    }

    private var zoomedHeader: some View {
        let style = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: timeZone)
        let rangeText = "\(activeXDomain.lowerBound.formatted(style)) – \(activeXDomain.upperBound.formatted(style))"
        return HStack(spacing: 8) {
            Text(rangeText)
                .font(.caption.weight(.medium).monospacedDigit())
                .foregroundStyle(.secondary)
            Spacer(minLength: 4)
            Button("Reset") { visibleRange = nil }
                .font(.caption.weight(.semibold))
                .buttonStyle(.plain)
                .foregroundStyle(Color.emphasis)
        }
    }

    private func readout(_ readout: DayEnergyPresentation.Readout) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 10) {
                Text(readout.time).font(.caption.weight(.semibold))
                if let soc = readout.batterySoc {
                    HStack(spacing: 3) {
                        Image(systemName: "battery.75percent")
                            .font(.caption2)
                            .foregroundStyle(TodayEnergyMetric.battery.tint)
                        Text(soc)
                    }
                }
                if let forecast = readout.forecast {
                    HStack(spacing: 3) {
                        Circle().fill(DayChartSeries.solar.color.opacity(0.55)).frame(width: 6, height: 6)
                        Text(forecast).foregroundStyle(.secondary)
                    }
                }
            }
            if !readout.values.isEmpty {
                HStack(spacing: 10) {
                    ForEach(readout.values, id: \.series) { value in
                        HStack(spacing: 3) {
                            Circle().fill(value.series.color).frame(width: 6, height: 6)
                            Text(value.text)
                        }
                        .lineLimit(1)
                        .fixedSize()
                    }
                }
            }
        }
        .font(.caption.monospacedDigit())
    }
}
