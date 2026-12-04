import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Reads today's site-local day from the history store into `todayFlowDay`.
    /// Publishes `nil` when the site, its time zone or a complete day is unknown.
    func refreshTodayFlowDay() async {
        let generation = siteGeneration
        let siteID = selectedSiteID
        guard let timeZone = knownSiteTimeZone else {
            todayFlowDay = nil
            return
        }
        let currentNow = now()
        let todayDate = SolarHistoryStore.dayString(currentNow, timeZone: timeZone)
        if let record = today.response?.day, record.day == todayDate,
           let flowDay = EnergyFlowDay(record: record) {
            todayFlowDay = flowDay
            return
        }
        guard let accountScopeID else {
            todayFlowDay = nil
            return
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let midnight = calendar.startOfDay(for: currentNow)
        let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: siteID)
        let days = try? await history.flowDays(scope: scope, from: midnight, to: midnight)
        guard generation == siteGeneration, !Task.isCancelled else { return }
        if let stored = days?.first(where: { $0.day == todayDate }) {
            todayFlowDay = stored
        } else if todayFlowDay?.day != todayDate {
            todayFlowDay = nil
        }
        if todayFlowDay == nil, canRequestAccountData, let api = api as? any SiteDaysAPI {
            let response = try? await api.fetchSiteDays(siteID: siteID, from: todayDate, changedSince: nil)
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
            if todayFlowDay == nil, SolarHistoryStore.dayString(now(), timeZone: timeZone) == todayDate,
               let record = response?.days.first(where: { $0.day == todayDate && $0.status != .missing }),
               let flowDay = EnergyFlowDay(record: record) {
                todayFlowDay = flowDay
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
        guard let day = todayFlowDay, let timeZone = knownSiteTimeZone,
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
        let generation = siteGeneration
        await refreshTodayFlowDay()
        guard generation == siteGeneration, !Task.isCancelled else { return }
        loadTodayForecastIfMissing()
        if let response = bill.response { await refreshFlowConsumers(for: response, generation: generation) }
    }

    func refreshFlowConsumers(for response: MobileBillResponse, generation: Int) async {
        if usesServerSolarAnalysis {
            await catchUpToday(to: response.sources.energyDataThrough, generation: generation)
        } else {
            await syncSavingsFlows(for: response, generation: generation)
        }
    }

    /// The bill can see newer stored readings than the chart. Revalidate just Today without asking Tesla to import.
    private func catchUpToday(to through: Date?, generation: Int) async {
        guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled, todayTask == nil,
              let through, let local = todayFlowDay, let timeZone = knownSiteTimeZone else { return }
        let siteZone = SiteTimeZone(timeZone)
        let localDate = siteZone.localDayString(for: now())
        guard local.day == localDate, siteZone.localDayString(for: through) == localDate else { return }
        let localThrough = TodayEnergySummary(flowDay: local).energyDataThrough ?? .distantPast
        guard through > localThrough else { return }
        let siteID = selectedSiteID
        let task = Task {
            await performToday(siteID: siteID, generation: generation, mode: .checkOnly)
        }
        todayTask = task
        await task.value
    }

    /// The day charts draw the published solar forecast, which otherwise only loads when Bill or
    /// Smart Shift appears. Loads it once when missing; the provider caches keep repeat loads cheap.
    func loadTodayForecastIfMissing() {
        guard solarForecastPublication == nil, !forecastOperationPending else { return }
        Task { await loadTimingDetailAppeared(surface: nil) }
    }

    /// The published day is yesterday's (or older): the site-local date rolled over while the app ran.
    var todayFlowDayIsFromEarlierDay: Bool {
        guard let day = todayFlowDay?.day, let timeZone = siteTimeZone else { return false }
        return day != SolarHistoryStore.dayString(now(), timeZone: timeZone)
    }
}
