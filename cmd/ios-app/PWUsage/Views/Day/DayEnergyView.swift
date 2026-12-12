import PWUsageCore
import SwiftUI

struct DayCacheKey: Hashable {
    let siteID: String
    let dayStart: Date
}

/// One day of energy flows from the phone's history store (or fetched on demand for past days),
/// with a top-bar calendar picker, animated swipe navigation, pinch-to-zoom, collapsible Energy and
/// Battery SoC charts, compact metric toggle tiles in portrait, and full-bleed floating chrome in landscape.
struct DayEnergyView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.dismiss) private var dismiss

    /// `nil` tracks today reactively as readings arrive; non-nil holds a past site-local day's midnight.
    @State var selectedDayStart: Date?
    @State var dayCache: [DayCacheKey: EnergyFlowDay] = [:]
    @State var isLoadingPastDay = false
    @State private var chartFilter = DayChartFilter.all
    @AppStorage("dayChart.showPowerChart") private var isPowerExpanded = true
    @AppStorage("dayChart.showBatterySoc") private var isSocExpanded = true
    @State private var isShowingDatePicker = false
    /// `-1` moving to an earlier day (slide in from leading), `+1` moving later (slide in from trailing).
    @State var transitionDirection = 0
    @State var swipeOffset: CGFloat = 0
    @State var landscapeSelectedTime: Date?
    @State var landscapeVisibleRange: ClosedRange<Date>?

    private var isLandscape: Bool { verticalSizeClass == .compact }
    private var usesFullBleedLandscape: Bool { isLandscape && !dynamicTypeSize.isAccessibilitySize }

    var timeZone: TimeZone {
        coordinator.siteTimeZone ?? .current
    }

    var siteCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }

    var todayStart: Date {
        siteCalendar.startOfDay(for: coordinator.now())
    }

    var activeDayStart: Date {
        selectedDayStart ?? todayStart
    }

    var isViewingToday: Bool {
        selectedDayStart == nil || siteCalendar.isDate(activeDayStart, inSameDayAs: todayStart)
    }

    var activeCacheKey: DayCacheKey {
        DayCacheKey(siteID: coordinator.selectedSiteID, dayStart: activeDayStart)
    }

    private var activeDay: EnergyFlowDay? {
        isViewingToday ? coordinator.todayFlowDay : dayCache[activeCacheKey]
    }

    private var activeRateBands: [DayChartRateBand] {
        if isViewingToday { return coordinator.todayRateBands }
        return activeDay.map(coordinator.rateBands(for:)) ?? []
    }

    private var navTitle: String {
        DayEnergyPresentation.navigationTitle(for: activeDayStart, now: coordinator.now(), timeZone: timeZone)
    }

    private var dateHeaderTitle: String {
        DayEnergyPresentation.dateHeaderTitle(for: activeDayStart, now: coordinator.now(), timeZone: timeZone)
    }

    private var model: DayChartModel? {
        activeDay.map {
            DayChartModel(
                day: $0,
                forecast: isViewingToday ? (coordinator.solarForecastPublication?.intervals ?? []) : [],
                now: coordinator.now(),
                timeZone: timeZone
            )
        }
    }

    private var swipeCallbacks: DaySwipeCallbacks {
        DaySwipeCallbacks(onChanged: handleSwipeChanged, onEnded: handleSwipeEnded)
    }

    private var landscapeReadout: DayEnergyPresentation.Readout? {
        guard let model, let time = landscapeSelectedTime else { return nil }
        return DayEnergyPresentation.readout(
            selection: model.selection(at: time),
            timeZone: timeZone,
            visibleSeries: chartFilter.visibleSeries,
            includeForecast: chartFilter.showsSolarForecast
        )
    }

    private var landscapeZoomText: String? {
        guard let range = landscapeVisibleRange else { return nil }
        let style = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: timeZone)
        return "\(range.lowerBound.formatted(style)) – \(range.upperBound.formatted(style))"
    }

    var body: some View {
        Group {
            if usesFullBleedLandscape {
                landscapeFullBleedBody
            } else if dynamicTypeSize.isAccessibilitySize {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) { dayContent(fillsHeight: false) }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                }
            } else {
                dayContent(fillsHeight: true)
                    .id(activeDayStart)
                    .transition(dayTransition)
                    .offset(x: swipeOffset)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .frame(maxWidth: SectionTheme.maxContentWidth, maxHeight: .infinity)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .clipped()
            }
        }
        .background(usesFullBleedLandscape ? Color(.systemBackground) : SectionTheme.groupedBackground)
        .toolbar(.hidden, for: .tabBar)
        .toolbar(usesFullBleedLandscape ? .hidden : .visible, for: .navigationBar)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                datePickerTitleButton
            }
            if !isViewingToday {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Today") { selectDay(todayStart, animated: true) }
                }
            }
        }
        .sheet(isPresented: $isShowingDatePicker) {
            datePickerSheet
        }
        .task(id: coordinator.selectedSiteID) { await coordinator.dayScreenAppeared() }
        .task(id: activeCacheKey) { await loadActiveAndAdjacentDays() }
        .onChange(of: activeCacheKey) { _, _ in
            landscapeSelectedTime = nil
            landscapeVisibleRange = nil
        }
        .accessibilityIdentifier("day.screen")
    }

    private var landscapeFullBleedBody: some View {
        VStack(spacing: 4) {
            DayLandscapeTopBar(
                navTitle: navTitle,
                dateAccessibilityLabel: dateHeaderTitle,
                isViewingToday: isViewingToday,
                totals: model?.hasReadings == true ? model?.totals : nil,
                filter: $chartFilter,
                readout: landscapeReadout,
                zoomedRangeText: landscapeZoomText,
                onBack: { dismiss() },
                onOpenDatePicker: { isShowingDatePicker = true },
                onJumpToToday: { selectDay(todayStart, animated: true) },
                onResetZoom: { landscapeVisibleRange = nil }
            )
            landscapeChartCanvas
                .id(activeDayStart)
                .transition(dayTransition)
                .offset(x: swipeOffset)
                .clipped()
        }
        .padding(.horizontal, 8)
        .padding(.top, 4)
        .padding(.bottom, 2)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var landscapeChartCanvas: some View {
        if !isViewingToday, activeDay == nil, isLoadingPastDay {
            ProgressView("Loading day…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let model, model.hasReadings {
            DayEnergyChart(
                model: model,
                timeZone: timeZone,
                rateBands: activeRateBands,
                dayLabel: navTitle,
                filter: $chartFilter,
                isPowerExpanded: $isPowerExpanded,
                isSocExpanded: $isSocExpanded,
                showsHeaderBar: false,
                fillsHeight: true,
                socHeight: 62,
                externalSelectedTime: $landscapeSelectedTime,
                externalVisibleRange: $landscapeVisibleRange,
                swipe: swipeCallbacks
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            EmptyCard(
                symbol: "chart.xyaxis.line",
                title: isViewingToday ? "No energy data yet" : "No energy data",
                message: isViewingToday
                    ? "Today's readings appear here once your Powerwall reports them."
                    : "No readings were recorded for \(dateHeaderTitle)."
            )
            .simultaneousGesture(fallbackSwipeGesture)
        }
    }

    private var datePickerTitleButton: some View {
        Button {
            isShowingDatePicker = true
        } label: {
            HStack(spacing: 4) {
                Text(navTitle)
                    .font(.headline)
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .foregroundStyle(.primary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(dateHeaderTitle)
        .accessibilityHint("Opens a calendar to pick a day")
        .accessibilityIdentifier("day.datePickerButton")
    }

    @ViewBuilder private func dayContent(fillsHeight: Bool) -> some View {
        if !isViewingToday, activeDay == nil, isLoadingPastDay {
            StatusCard {
                ProgressView("Loading day…")
                    .frame(maxWidth: .infinity, maxHeight: fillsHeight ? .infinity : 280)
            }
        } else if let model, model.hasReadings {
            VStack(alignment: .leading, spacing: 12) {
                StatusCard {
                    DayEnergyChart(
                        model: model,
                        timeZone: timeZone,
                        rateBands: activeRateBands,
                        dayLabel: navTitle,
                        filter: $chartFilter,
                        isPowerExpanded: $isPowerExpanded,
                        isSocExpanded: $isSocExpanded,
                        fillsHeight: fillsHeight,
                        socHeight: 84,
                        swipe: swipeCallbacks
                    )
                }
                .frame(maxHeight: fillsHeight ? .infinity : nil)
                DayMetricToggleGrid(totals: model.totals, filter: $chartFilter)
                    .simultaneousGesture(fallbackSwipeGesture)
            }
        } else {
            EmptyCard(
                symbol: "chart.xyaxis.line",
                title: isViewingToday ? "No energy data yet" : "No energy data",
                message: isViewingToday
                    ? "Today's readings appear here once your Powerwall reports them."
                    : "No readings were recorded for \(dateHeaderTitle)."
            )
            .simultaneousGesture(fallbackSwipeGesture)
        }
    }

    private var datePickerSheet: some View {
        NavigationStack {
            DatePicker(
                "Select Day",
                selection: datePickerBinding,
                in: ...todayStart,
                displayedComponents: .date
            )
            .datePickerStyle(.graphical)
            .environment(\.timeZone, timeZone)
            .environment(\.calendar, siteCalendar)
            .padding(.horizontal)
            .navigationTitle("Choose a Day")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if !isViewingToday {
                        Button("Today") {
                            selectDay(todayStart)
                            isShowingDatePicker = false
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { isShowingDatePicker = false }
                }
            }
        }
        .presentationDetents([.medium])
    }

    private var datePickerBinding: Binding<Date> {
        Binding(
            get: { activeDayStart },
            set: { newDate in
                selectDay(newDate)
                isShowingDatePicker = false
            }
        )
    }
}
