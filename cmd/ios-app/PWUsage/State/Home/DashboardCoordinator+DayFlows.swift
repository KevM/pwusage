import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Reads today's site-local day from the history store into `todayFlowDay`.
    /// Publishes `nil` when the site, its time zone or a complete day is unknown.
    func refreshTodayFlowDay() async {
        let generation = siteGeneration
        let siteID = selectedSiteID
        guard let accountScopeID, let timeZone = flowDayTimeZone else {
            todayFlowDay = nil
            return
        }
        let currentNow = now()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let midnight = calendar.startOfDay(for: currentNow)
        let today = SolarHistoryStore.dayString(currentNow, timeZone: timeZone)
        let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: siteID)
        let days = try? await history.flowDays(scope: scope, from: midnight, to: midnight)
        guard generation == siteGeneration, !Task.isCancelled else { return }
        if let stored = days?.first(where: { $0.day == today }) {
            todayFlowDay = stored
        } else if todayFlowDay?.day != today {
            todayFlowDay = nil
        }
        if todayFlowDay == nil, canRequestAccountData, let api = api as? any SiteDaysAPI {
            let response = try? await api.fetchSiteDays(siteID: siteID, from: today, changedSince: nil)
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
            if todayFlowDay == nil, SolarHistoryStore.dayString(now(), timeZone: timeZone) == today,
               let record = response?.days.first(where: { $0.day == today && $0.status != .missing }) {
                todayFlowDay = EnergyFlowDay(
                    day: record.day, dayStart: record.dayStart,
                    solarWh: record.solarWh.map { $0.map(Float.init) },
                    loadWh: record.loadWh.map { $0.map(Float.init) },
                    gridWh: record.gridWh.map { $0.map(Float.init) },
                    batteryWh: record.batteryWh.map { $0.map(Float.init) },
                    batterySoc: record.batterySoc.map { $0.map(Float.init) }
                )
            }
        }
        // The chart's rate bands need the plan; the saved copy is on disk even before the Bill tab opens.
        if savingsTimeline == nil, let saved = await savedTimeline(for: scope)?.timeline,
           generation == siteGeneration, savingsTimeline == nil {
            savingsTimeline = saved
        }
    }

    /// Splits today into rate periods from the rate plan. Runs when the day or the plan changes, not
    /// on every render, since it resolves the plan for each 5-minute slot.
    func updateTodayRateBands() {
        guard let day = todayFlowDay, let timeZone = flowDayTimeZone,
              let timeline = savingsTimeline, let resolver = RatePeriodResolver(timeline: timeline) else {
            if !todayRateBands.isEmpty { todayRateBands = [] }
            return
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: day.dayStart) ?? day.dayStart.addingTimeInterval(86400)
        let bands = DayChartRateBands.bands(from: day.dayStart, to: dayEnd) {
            resolver.scheduleMatch(at: $0)?.window.touName
        }
        if bands != todayRateBands { todayRateBands = bands }
    }

    /// The day screen opened: show what the phone holds now, then catch up with the server if behind.
    func dayScreenAppeared() async {
        await refreshTodayFlowDay()
        loadTodayForecastIfMissing()
        guard let response = bill.response else { return }
        await syncSavingsFlows(for: response, generation: siteGeneration)
    }

    /// The day charts draw the published solar forecast, which otherwise only loads when Bill or
    /// Smart Shift appears. Loads it once when missing; the provider caches keep repeat loads cheap.
    func loadTodayForecastIfMissing() {
        guard solarForecastPublication == nil, !forecastOperationPending else { return }
        Task { await loadTimingDetailAppeared(surface: nil) }
    }

    /// The published day is yesterday's (or older): the site-local date rolled over while the app ran.
    var todayFlowDayIsFromEarlierDay: Bool {
        guard let day = todayFlowDay?.day, let timeZone = flowDayTimeZone else { return false }
        return day != SolarHistoryStore.dayString(now(), timeZone: timeZone)
    }

    private var flowDayTimeZone: TimeZone? {
        let identifier = live.response?.site.timezone ?? bill.response?.site.timezone
        return identifier.flatMap(TimeZone.init(identifier:))
    }
}
