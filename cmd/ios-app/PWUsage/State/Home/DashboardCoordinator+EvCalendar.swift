import Foundation
import OSLog
import PWUsageCore

private let evPlanLogger = Logger(subsystem: "fm.rodeo.pwusage", category: "ev-plan")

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
        evForecastRefreshFailed = false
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
        do {
            try evPlanStore.save(snapshot, for: scope)
        } catch {
            let kind = String(describing: type(of: error))
            evPlanLogger.error("Could not save the charging plan: \(kind, privacy: .public)")
        }
    }

    /// Fetches the trips once per forecast `generatedAt`; `force` fetches again. Needs a loaded forecast
    /// with calendars: a saved one proves nothing about today's trips.
    func refreshEvTripsIfNeeded(force: Bool) async {
        guard canRequestAccountData, let evCalendarAPI, let forecast = loadedEvForecast,
              forecast.hasCalendars else { return }
        let key = forecast.generatedAt
        if !force, evTripsRequestedFor == key { return }
        evTripsRequestedFor = key
        evTripsRequestToken += 1
        let token = evTripsRequestToken
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            let response = try await evCalendarAPI.fetchEvCalendarTrips(siteID: siteID)
            // Only the newest request, for the forecast still on screen, may publish or save.
            guard canApplyEvAnswer(siteID: siteID, generation: generation), token == evTripsRequestToken,
                  let current = loadedEvForecast, current.hasCalendars, current.generatedAt == key else {
                releaseEvTripsGate(key: key, token: token, generation: generation)
                return
            }
            evTrips = response.trips.map(EvSavedTrip.init)
            saveEvPlan(forecast: current)
        } catch {
            releaseEvTripsGate(key: key, token: token, generation: generation)
        }
    }

    /// A request that did not land must not leave the gate claiming trips were fetched for `key`.
    private func releaseEvTripsGate(key: String, token: Int, generation: Int) {
        if generation == siteGeneration, token == evTripsRequestToken, evTripsRequestedFor == key {
            evTripsRequestedFor = nil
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
            await applyEvCalendarForecast(forecast, generation: generation)
        } catch is CancellationError {
            return
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData else { return }
            if loadedEvForecast == nil { evForecastState = .failed(saved: evSavedPlan) }
            evForecastRefreshFailed = true
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not load EV charging forecast."
        }
    }

    /// `generation` is the `siteGeneration` the caller's request began under, when it knows it. Without it the
    /// answer is still dropped after sign-out or for another home, but not across sign-out and sign-in again.
    func applyEvCalendarForecast(_ forecast: EvCalendarForecast, generation: Int? = nil) async {
        guard canRequestAccountData, forecast.siteId == selectedSiteID,
              generation.map({ $0 == siteGeneration }) ?? true else { return }
        evForecastState = .loaded(forecast)
        if !forecast.hasCalendars {
            evTrips = []
            evTripsRequestedFor = nil
        }
        saveEvPlan(forecast: forecast)
        evCalendarLastLoadedAt = now()
        evCalendarError = nil
        evForecastRefreshFailed = false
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
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData else { return false }
            await applyEvCalendarForecast(forecast, generation: generation)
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
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData else { return }
            await applyEvCalendarForecast(forecast, generation: generation)
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID else { return }
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not dismiss prompt."
        }
    }
}
