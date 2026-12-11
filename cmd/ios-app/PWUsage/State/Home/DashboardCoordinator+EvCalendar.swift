import Foundation
import PWUsageCore

extension DashboardCoordinator {
    var evCalendarAPI: (any EvCalendarAPI)? { api as? any EvCalendarAPI }

    /// The forecast to show: loaded, or the saved one while waiting or after a failure.
    var evCalendarForecast: EvCalendarForecast? { evForecastState.forecast }

    /// Only a forecast the server answered this session. Notifications and the detected-charge
    /// prompt act on live questions, so they never read a saved plan.
    var loadedEvForecast: EvCalendarForecast? {
        guard case let .loaded(forecast) = evForecastState else { return nil }
        return forecast
    }

    private var evSavedPlan: EvPlanSnapshot? {
        switch evForecastState {
        case let .waiting(saved), let .failed(saved): saved
        case .unsupported, .loaded: nil
        }
    }

    /// Sets the state for the selected home: its saved plan if there is one, otherwise waiting.
    /// A home without a calendar API (the demo) is `.unsupported` and never touches the disk.
    func restoreEvPlan(loadSaved: Bool = true) {
        evTrips = []
        evTripsRequestedFor = nil
        guard evCalendarAPI != nil else {
            evForecastState = .unsupported
            return
        }
        var saved: EvPlanSnapshot?
        if loadSaved, let scope = solarScope,
           let snapshot = evPlanStore.snapshot(for: scope), snapshot.forecast.siteId == selectedSiteID {
            saved = snapshot
        }
        evForecastState = .waiting(saved: saved)
        evTrips = saved?.trips ?? []
    }

    /// Whether an answer that began under `generation` for `siteID` may still be shown or saved.
    private func canApplyEvAnswer(siteID: String, generation: Int) -> Bool {
        generation == siteGeneration && siteID == selectedSiteID && canRequestAccountData && !Task.isCancelled
    }

    private func saveEvPlan(forecast: EvCalendarForecast) {
        guard let scope = solarScope, forecast.siteId == selectedSiteID else { return }
        let snapshot = EvPlanSnapshot(forecast: forecast, trips: evTrips, savedAt: now())
        try? evPlanStore.save(snapshot, for: scope)
    }

    /// Fetches the trips once per forecast `generatedAt`; `force` fetches again. Needs a loaded forecast
    /// with calendars: a saved one proves nothing about today's trips.
    func refreshEvTripsIfNeeded(force: Bool) async {
        guard canRequestAccountData, let evCalendarAPI, let forecast = loadedEvForecast,
              forecast.hasCalendars else { return }
        let key = forecast.generatedAt
        if !force, evTripsRequestedFor == key { return }
        evTripsRequestedFor = key
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            let response = try await evCalendarAPI.fetchEvCalendarTrips(siteID: siteID)
            guard canApplyEvAnswer(siteID: siteID, generation: generation) else {
                if generation == siteGeneration, evTripsRequestedFor == key { evTripsRequestedFor = nil }
                return
            }
            evTrips = response.trips.map(EvSavedTrip.init)
            if let current = loadedEvForecast { saveEvPlan(forecast: current) }
        } catch {
            if generation == siteGeneration, evTripsRequestedFor == key { evTripsRequestedFor = nil }
        }
    }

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
            guard canApplyEvAnswer(siteID: siteID, generation: generation) else { return }
            await applyEvCalendarForecast(forecast)
        } catch is CancellationError {
            return
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData else { return }
            if loadedEvForecast == nil { evForecastState = .failed(saved: evSavedPlan) }
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not load EV charging forecast."
        }
    }

    func applyEvCalendarForecast(_ forecast: EvCalendarForecast) async {
        evForecastState = .loaded(forecast)
        if !forecast.hasCalendars {
            evTrips = []
            evTripsRequestedFor = nil
        }
        saveEvPlan(forecast: forecast)
        evCalendarLastLoadedAt = now()
        evCalendarError = nil
        await syncEvNotificationsIfNeeded()
    }

    func syncEvNotificationsIfNeeded() async {
        guard let scheduler = evChargeNotificationScheduler else { return }
        let siteID = selectedSiteID
        guard let forecast = loadedEvForecast, forecast.siteId == siteID else {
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
