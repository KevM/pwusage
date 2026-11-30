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
        todayFlowDay = days?.first { $0.day == today }
    }

    /// The day screen opened: show what the phone holds now, then catch up with the server if behind.
    func dayScreenAppeared() async {
        await refreshTodayFlowDay()
        guard let response = bill.response else { return }
        await syncSavingsFlows(for: response, generation: siteGeneration)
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
