import PWUsageCore
import SwiftUI

/// One day of flows from the phone's history store: today for now. The date arrows are built but
/// hidden until past days ship.
struct DayEnergyView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var visibility = DayChartVisibility()

    private var timeZone: TimeZone {
        let identifier = coordinator.live.response?.site.timezone ?? coordinator.bill.response?.site.timezone
        return identifier.flatMap(TimeZone.init(identifier:)) ?? .current
    }

    private var model: DayChartModel? {
        coordinator.todayFlowDay.map {
            DayChartModel(
                day: $0, forecast: coordinator.solarForecastPublication?.intervals ?? [],
                now: coordinator.now(), timeZone: timeZone
            )
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                dateHeader
                if let model, model.hasReadings {
                    StatusCard {
                        DayEnergyChart(model: model, timeZone: timeZone, rateBands: coordinator.todayRateBands,
                                       visibleSeries: visibility.visible)
                    }
                    totals(model.totals)
                } else {
                    EmptyCard(symbol: "chart.xyaxis.line", title: "No energy data yet",
                              message: "Today's readings appear here once your Powerwall reports them.")
                }
            }
            .padding(16)
            .frame(maxWidth: SectionTheme.maxContentWidth)
            .frame(maxWidth: .infinity)
        }
        .background(SectionTheme.groupedBackground)
        .navigationTitle("Today")
        .navigationBarTitleDisplayMode(.inline)
        .task { await coordinator.dayScreenAppeared() }
        .accessibilityIdentifier("day.screen")
    }

    private var dateHeader: some View {
        HStack {
            arrow("chevron.left", label: "Previous day")
            Spacer()
            Text(coordinator.now(), format: Date.FormatStyle(timeZone: timeZone).weekday(.wide).month().day())
                .font(.headline)
            Spacer()
            arrow("chevron.right", label: "Next day")
        }
    }

    private func arrow(_ symbol: String, label: String) -> some View {
        Button {} label: { Image(systemName: symbol) }
            .accessibilityLabel(label)
            .hidden()
            .accessibilityHidden(true)
    }

    /// The day's totals, one tile per chart line: tap to hide or show a line, hold to see only it.
    @ViewBuilder private func totals(_ totals: DayEnergyTotals) -> some View {
        let tiles = TodayEnergyPresentation.tiles(
            homeKwh: totals.loadWh / 1000, solarKwh: totals.solarWh / 1000,
            gridNetKwh: (totals.importWh - totals.exportWh) / 1000,
            batteryNetKwh: (totals.dischargeWh - totals.chargeWh) / 1000
        )
        if dynamicTypeSize.isAccessibilitySize {
            VStack(spacing: 10) { toggleTiles(tiles) }
        } else {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                toggleTiles(tiles)
            }
        }
    }

    private func toggleTiles(_ tiles: [MetricTile]) -> some View {
        ForEach(TodayEnergyMetric.allCases, id: \.self) { metric in
            DayMetricToggleTile(tile: tiles[metric.index], series: DayChartSeries(metric), visibility: $visibility)
        }
    }
}
