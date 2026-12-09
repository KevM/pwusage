import Foundation
import PWUsageCore

extension DashboardCoordinator {
    var evCalendarAPI: (any EvCalendarAPI)? { api as? any EvCalendarAPI }

    func refreshEvCalendarForecast(forceSync: Bool = false, bypassCooldown: Bool = false) async {
        guard canRequestAccountData, let evCalendarAPI, !Task.isCancelled else { return }
        if !forceSync,
           !bypassCooldown,
           let lastLoaded = evCalendarLastLoadedAt,
           now().timeIntervalSince(lastLoaded) < 20 {
            await syncEvNotificationsIfNeeded()
            return
        }

        let siteID = selectedSiteID
        let generation = siteGeneration
        evCalendarTask?.cancel()
        let task = Task<EvCalendarForecast?, Error> {
            if forceSync {
                return try await evCalendarAPI.syncEvCalendar(siteID: siteID, force: true)
            }
            return try await evCalendarAPI.fetchEvCalendarForecast(siteID: siteID, syncIfStale: true)
        }
        evCalendarTask = task
        do {
            guard let forecast = try await task.value else { return }
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData else { return }
            await applyEvCalendarForecast(forecast)
        } catch is CancellationError {
            return
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID else { return }
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not load EV charging forecast."
        }
    }

    func applyEvCalendarForecast(_ forecast: EvCalendarForecast) async {
        evCalendarForecast = forecast
        evCalendarLastLoadedAt = now()
        evCalendarError = nil
        await syncEvNotificationsIfNeeded()
    }

    func syncEvNotificationsIfNeeded() async {
        guard let scheduler = evChargeNotificationScheduler else { return }
        let siteID = selectedSiteID
        guard let forecast = evCalendarForecast, forecast.siteId == siteID else {
            evNotificationStatus = await scheduler.authorizationStatus()
            return
        }
        evNotificationStatus = await scheduler.sync(siteID: siteID, forecast: forecast, now: now())
    }

    func enableEvChargeNotifications() async {
        guard let scheduler = evChargeNotificationScheduler else { return }
        let status = await scheduler.requestAuthorization()
        evNotificationStatus = status
        await syncEvNotificationsIfNeeded()
    }

    @discardableResult
    func confirmDetectedEvCharge(vehicleJobID: String, socPct: Double, chargeEndedAt: String) async -> Bool {
        guard canRequestAccountData, let evCalendarAPI else { return false }
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            let forecast = try await evCalendarAPI.confirmDetectedEvCharge(
                siteID: siteID,
                vehicleJobID: vehicleJobID,
                socPct: socPct,
                chargeEndedAt: chargeEndedAt
            )
            guard generation == siteGeneration, siteID == selectedSiteID else { return false }
            await applyEvCalendarForecast(forecast)
            return true
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID else { return false }
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not confirm charge."
            return false
        }
    }

    func dismissDetectedEvCharge(chargeEndedAt: String) async {
        guard canRequestAccountData, let evCalendarAPI else { return }
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            let forecast = try await evCalendarAPI.dismissDetectedEvCharge(
                siteID: siteID,
                chargeEndedAt: chargeEndedAt
            )
            guard generation == siteGeneration, siteID == selectedSiteID else { return }
            await applyEvCalendarForecast(forecast)
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID else { return }
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not dismiss prompt."
        }
    }
}
