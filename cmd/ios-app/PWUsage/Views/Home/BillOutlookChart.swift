import Charts
import PWUsageCore
import SwiftUI

/// Where a balance sits on the Billing and Smart Shift charts. They read like a bill: using more
/// grid energy moves the line up toward cost, an export cushion sits below zero, and zero is the goal.
enum EnergyBalanceColors {
    static let owed = Color.orange
    static let banked = Color.green
    static let rule = Color.gray.opacity(0.6)
}

enum EnergyBalanceAxis {
    /// Net grid energy is already positive for an import gap.
    static func position(forNetGrid netGridKwh: Double) -> Double { netGridKwh }
    /// A bank is positive when banked, so it plots below zero.
    static func position(forBank bankKwh: Double) -> Double { -bankKwh }
    static func plotsHigher(bank: Double, than other: Double) -> Bool {
        position(forBank: bank) >= position(forBank: other)
    }
}

/// Shared zero line with the import-gap band above it and the export-cushion band below it.
struct EnergyBalanceBackdrop: ChartContent {
    let timeRange: ClosedRange<Date>
    let balanceRange: ClosedRange<Double>
    var body: some ChartContent {
        RectangleMark(xStart: .value("Start", timeRange.lowerBound), xEnd: .value("End", timeRange.upperBound),
                      yStart: .value("Zero", 0), yEnd: .value("Top", balanceRange.upperBound))
            .foregroundStyle(EnergyBalanceColors.owed.opacity(0.14))
        RectangleMark(xStart: .value("Start", timeRange.lowerBound), xEnd: .value("End", timeRange.upperBound),
                      yStart: .value("Bottom", balanceRange.lowerBound), yEnd: .value("Zero", 0))
            .foregroundStyle(EnergyBalanceColors.banked.opacity(0.12))
        RuleMark(y: .value("Zero", 0))
            .foregroundStyle(EnergyBalanceColors.rule)
            .lineStyle(StrokeStyle(lineWidth: 1))
    }
}

struct BillOutlookChart: View {
    let history: BillOutlookHistory
    let projected: [BillOutlookPoint]
    let cycleStart: Date
    let cycleEnd: Date
    let now: Date
    let timeZone: String
    let currency: String
    /// The bill's rate-period totals so far; lane headers show these until a day is selected.
    let totals: [Period]
    @State private var selectedDate: Date?
    @State private var scrubDate: Date?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var points: [BillOutlookPoint] {
        history.points.filter(\.complete) + projected.dropFirst()
    }
    private var selection: BillOutlookPoint? {
        selectedDate.flatMap { BillOutlookPresentation.selection(in: points, date: $0) }
    }
    private var periods: [BillOutlookPeriod] {
        var values: [String: BillOutlookPeriod] = [:]
        for point in history.points + projected { for period in point.periods { values[period.key] = period } }
        return values.values.sorted { $0.key < $1.key }
    }
    private func energy(_ point: BillOutlookPoint, key: String) -> Double {
        EnergyBalanceAxis.position(forNetGrid: point.periods.first { $0.key == key }?.netGridKwh ?? 0)
    }
    private func date(_ value: Date) -> String {
        DashboardPresentation.date(value, timeZoneIdentifier: timeZone, dateStyle: .short)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 16) { Text("Bill outlook").font(.headline); Spacer(minLength: 0); legends }
                VStack(alignment: .leading, spacing: 8) {
                    Text("Bill outlook").font(.headline); HStack(spacing: 16) { legends }
                }
            }
            ForEach(periods, id: \.key) { period in
                lane(period)
            }
            HStack {
                Text(date(cycleStart))
                Spacer()
                Text(date(cycleEnd))
            }.font(.caption2).foregroundStyle(.secondary).padding(.top, -10)
            if let selection {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(date(selection.date)).font(.subheadline.weight(.semibold))
                        Spacer()
                        Text(DashboardPresentation.currency(selection.estimatedCost, code: currency))
                            .font(.subheadline.weight(.semibold)).monospacedDigit()
                    }
                    Text(
                        selection.date > history.observedThrough
                            ? String(
                                localized: "bill.outlook.estimatedFromExpected",
                                defaultValue: "Estimated from expected energy use")
                            : String(
                                localized: "bill.outlook.estimatedFromRecorded",
                                defaultValue: "Estimated from recorded energy"))
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Button("Show totals so far") { selectedDate = nil }
                        .font(.caption)
                }
            }
            if !history.complete {
                Text("Some recorded energy is missing. A full-cycle forecast is unavailable.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .onChange(of: scrubDate) { _, value in
            if let value { selectedDate = value }
        }
        .padding(17)
        .background(SectionTheme.secondaryGroupedBackground, in: RoundedRectangle(cornerRadius: 20))
    }
    @ViewBuilder private var legends: some View {
        legend(
            String(localized: "bill.outlook.legend.recorded", defaultValue: "Recorded"),
            dashed: false)
        if !projected.isEmpty {
            legend(
                String(localized: "bill.outlook.legend.estimated", defaultValue: "Estimated"),
                dashed: true)
        }
    }
    private func legend(_ label: String, dashed: Bool) -> some View {
        HStack(spacing: 5) {
            Path { path in path.move(to: .init(x: 0, y: 4)); path.addLine(to: .init(x: 20, y: 4)) }
                .stroke(Color.emphasis, style: StrokeStyle(lineWidth: 2, dash: dashed ? [4, 3] : []))
                .frame(width: 20, height: 8)
            Text(label).font(.caption)
        }
    }
    private func step(_ direction: Int) {
        // With no day selected, stepping starts from the latest recorded day.
        let current = selection ?? history.points.last(where: \.complete)
        guard let current, let index = points.firstIndex(where: { $0.date == current.date }) else { return }
        selectedDate = points[min(max(index + (selection == nil ? 0 : direction), 0), points.count - 1)].date
    }
    private func laneTitle(_ period: BillOutlookPeriod) -> some View {
        Text(DashboardPresentation.tariffPeriodTitle(period.periodName)).font(.caption.weight(.semibold))
            .fixedSize(horizontal: false, vertical: true)
    }
    @ViewBuilder private func laneBalance(_ period: BillOutlookPeriod) -> some View {
        let selected = selection.map { point in
            point.periods.first { $0.key == period.key }
                ?? .init(
                    tariffName: period.tariffName, periodName: period.periodName, netGridKwh: 0)
        }
        if let summary = BillOutlookPresentation.laneSummary(
            period: period, totals: totals, selected: selected) {
            Text(summary).font(.caption).monospacedDigit()
                .fixedSize(horizontal: false, vertical: true)
        }
    }
    private func lane(_ period: BillOutlookPeriod) -> some View {
        let recorded = history.points.filter(\.complete)
        let all = recorded + projected
        let values = all.map { energy($0, key: period.key) } + [0]
        let low = values.min() ?? 0, high = values.max() ?? 0
        let pad = max(2, (high - low) * 0.25)
        let balanceRange = (low - pad) ... (high + pad)
        let timeRange = cycleStart ... max(cycleEnd, cycleStart.addingTimeInterval(3600))
        return VStack(alignment: .leading, spacing: 5) {
            laneHeader(period)
            balanceChart(period, recorded: recorded, timeRange: timeRange, balanceRange: balanceRange)
        }
    }

    @ViewBuilder
    private func laneHeader(_ period: BillOutlookPeriod) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 3) { laneTitle(period); laneBalance(period) }
        } else {
            HStack { laneTitle(period); Spacer(); laneBalance(period) }
        }
        if Set(periods.map(\.tariffName)).count > 1 {
            Text(period.tariffName).font(.caption2).foregroundStyle(.secondary)
        }
    }

    private func balanceChart(_ period: BillOutlookPeriod, recorded: [BillOutlookPoint],
                              timeRange: ClosedRange<Date>, balanceRange: ClosedRange<Double>) -> some View {
        Chart {
            EnergyBalanceBackdrop(timeRange: timeRange, balanceRange: balanceRange)
            ForEach(Array(recorded.enumerated()), id: \.offset) { _, point in
                LineMark(x: .value("Date", point.date), y: .value("kWh", energy(point, key: period.key)),
                         series: .value(
                             "Source",
                             String(localized: "bill.outlook.legend.recorded", defaultValue: "Recorded")))
                    .foregroundStyle(Color.emphasis)
                    .lineStyle(StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
            }
            ForEach(Array(projected.enumerated()), id: \.offset) { _, point in
                LineMark(x: .value("Date", point.date), y: .value("kWh", energy(point, key: period.key)),
                         series: .value(
                             "Source",
                             String(localized: "bill.outlook.legend.estimated", defaultValue: "Estimated")))
                    .foregroundStyle(Color.emphasis).lineStyle(StrokeStyle(lineWidth: 2, dash: [4, 3]))
            }
            if now >= cycleStart && now < cycleEnd {
                RuleMark(x: .value("Now", now)).foregroundStyle(.secondary)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 3]))
                    .annotation(position: .overlay, alignment: .topLeading, spacing: 0,
                                overflowResolution: .init(x: .fit(to: .chart), y: .fit(to: .chart))) {
                        Text("Now").font(.caption2).foregroundStyle(.secondary).fixedSize().padding(3)
                            .background(.background.opacity(0.8))
                    }
            }
            RuleMark(x: .value("Cycle end", cycleEnd)).foregroundStyle(.secondary)
            if let selectedDate, let selection {
                RuleMark(x: .value("Selected", selectedDate)).foregroundStyle(Color.emphasis.opacity(0.5))
                PointMark(x: .value("Date", selection.date), y: .value("kWh", energy(selection, key: period.key)))
                    .foregroundStyle(Color.emphasis)
            }
        }
        .chartXScale(domain: timeRange).chartYScale(domain: balanceRange)
        .chartYAxis(.hidden)
        .chartXAxis(.hidden)
        .chartLegend(.hidden)
        .chartXSelection(value: $scrubDate)
        .frame(height: 125)
        .accessibilityLabel("\(period.periodName) export cushion and import gap in kilowatt-hours")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: step(1)
            case .decrement: step(-1)
            @unknown default: break
            }
        }
    }
}
