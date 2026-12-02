import PWUsageCore
import SwiftUI

/// One day of flows from the phone's history store: today for now. The date arrows are built but
/// hidden until past days ship. The filter menu in the top bar picks the chart's lines. A phone in
/// landscape gives the chart the whole screen: the date moves into the top bar, and the tab bar and
/// totals tiles step aside.
struct DayEnergyView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var visibility = DayChartVisibility()

    private var isLandscape: Bool { verticalSizeClass == .compact }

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

    private var dateText: String {
        coordinator.now().formatted(Date.FormatStyle(timeZone: timeZone).weekday(.wide).month().day())
    }

    var body: some View {
        let model = model?.hasReadings == true ? model : nil
        Group {
            if isLandscape {
                landscape(model)
            } else {
                portrait(model)
            }
        }
        .background(SectionTheme.groupedBackground)
        .navigationTitle(isLandscape ? dateText : "Today")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model != nil {
                ToolbarItem(placement: .topBarTrailing) { DayChartFilterMenu(visibility: $visibility) }
            }
        }
        .toolbarVisibility(isLandscape ? .hidden : .automatic, for: .tabBar)
        .task { await coordinator.dayScreenAppeared() }
        .accessibilityIdentifier("day.screen")
    }

    private func portrait(_ model: DayChartModel?) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                dateHeader
                if let model {
                    StatusCard { chart(model) }
                    totals(model.totals)
                } else {
                    emptyCard
                }
            }
            .padding(16)
            .frame(maxWidth: SectionTheme.maxContentWidth)
            .frame(maxWidth: .infinity)
        }
    }

    /// The chart alone, filling the screen without scrolling.
    @ViewBuilder private func landscape(_ model: DayChartModel?) -> some View {
        Group {
            if let model {
                StatusCard { chart(model, fillsHeight: true) }
                    .environment(\.dashboardCardsFillHeight, true)
            } else {
                emptyCard
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func chart(_ model: DayChartModel, fillsHeight: Bool = false) -> some View {
        DayEnergyChart(model: model, timeZone: timeZone, rateBands: coordinator.todayRateBands,
                       visibility: visibility, fillsHeight: fillsHeight)
    }

    private var emptyCard: some View {
        EmptyCard(symbol: "chart.xyaxis.line", title: "No energy data yet",
                  message: "Today's readings appear here once your Powerwall reports them.")
    }

    private var dateHeader: some View {
        HStack {
            arrow("chevron.left", label: "Previous day")
            Spacer()
            Text(dateText).font(.headline)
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

    @ViewBuilder private func totals(_ totals: DayEnergyTotals) -> some View {
        let tiles = TodayEnergyPresentation.tiles(
            homeKwh: totals.loadWh / 1000, solarKwh: totals.solarWh / 1000,
            gridNetKwh: (totals.importWh - totals.exportWh) / 1000,
            batteryNetKwh: (totals.dischargeWh - totals.chargeWh) / 1000
        )
        if dynamicTypeSize.isAccessibilitySize {
            VStack(spacing: 10) { ForEach(tiles.indices, id: \.self) { tiles[$0] } }
        } else {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                ForEach(tiles.indices, id: \.self) { tiles[$0] }
            }
        }
    }
}

/// The top bar's filter: a toggle per line and the forecast. The menu stays open while toggling, so
/// several changes take one trip; its icon fills while anything is hidden.
struct DayChartFilterMenu: View {
    @Binding var visibility: DayChartVisibility

    var body: some View {
        Menu {
            ForEach(DayChartSeries.allCases, id: \.self) { series in
                Toggle(isOn: Binding(get: { visibility.isVisible(series) },
                                     set: { _ in visibility.toggle(series) })) {
                    Label(series.rawValue, systemImage: series.symbol)
                }
            }
            Toggle(isOn: $visibility.showsForecast) { Label("Forecast", systemImage: "sun.haze") }
            Divider()
            Button("Show All") { visibility.showAll() }
                .disabled(!visibility.isFiltered)
                .menuActionDismissBehavior(.automatic)
        } label: {
            Label("Filter", systemImage: visibility.isFiltered
                ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        }
        .menuActionDismissBehavior(.disabled)
        .accessibilityLabel("Filter chart")
        .accessibilityValue(visibility.isFiltered ? "Filtered" : "Showing everything")
        .accessibilityIdentifier("day.filter")
    }
}
