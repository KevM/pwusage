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
    /// A home without a calendar API (an isolated preview) is `.unsupported` and never touches the disk.
    func restoreEvPlan(loadSaved: Bool = true) {
        evForecastRefreshFailed = false
        evHandledExpiry = nil
        evForecastAwaitsSession = false
        dropEvTrips()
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

    /// Trips have landed for the forecast on screen; before that, or after a failed request, nothing is known of
    /// the calendar.
    var evTripsAreKnown: Bool {
        evTripsLoadedFor != nil && evTripsLoadedFor == evForecastState.forecast?.generatedAt
    }

    /// Whether an answer that began under `generation` for `siteID` may still be shown or saved.
    private func canApplyEvAnswer(siteID: String, generation: Int) -> Bool {
        generation == siteGeneration && siteID == selectedSiteID && canRequestAccountData && !Task.isCancelled
    }

    /// Whether a screen opened for `siteID` under `generation` may still show or report an answer: false after
    /// sign-out, a home switch, or a sign-out and sign-in again.
    func isCurrentEvSession(siteID: String, generation: Int) -> Bool {
        generation == siteGeneration && siteID == selectedSiteID && canRequestAccountData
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

    /// Forgets the trips, and the stops that follow them, and lets answers still on the wire go unheard. For
    /// sign-out, a home switch and a home without calendars.
    private func dropEvTrips() {
        evTrips = []
        evTripsLoadedFor = nil
        evTripsRequest.reset()
        dropEvMapStops()
    }

    /// Fetches the trips once per forecast `generatedAt`; `force` fetches again. Needs a loaded forecast
    /// with calendars: a saved one proves nothing about today's trips. The coordinator owns the request, so a
    /// caller that is cancelled (its view's task restarting for another car) doesn't cancel it, and a caller that
    /// finds one running waits for its answer.
    func refreshEvTripsIfNeeded(force: Bool) async {
        guard canRequestAccountData, let evCalendarAPI, let forecast = loadedEvForecast,
              forecast.hasCalendars else { return }
        let key = forecast.generatedAt
        if !force, evTripsRequest.requestedFor == key {
            await evTripsRequest.task?.value
            return
        }
        evTripsRequest.requestedFor = key
        evTripsRequest.token += 1
        let token = evTripsRequest.token
        let siteID = selectedSiteID
        let generation = siteGeneration
        let task = Task {
            await fetchEvTrips(api: evCalendarAPI, key: key, token: token, siteID: siteID, generation: generation)
        }
        evTripsRequest.task = task
        await task.value
    }

    private func fetchEvTrips(api: any EvCalendarAPI, key: String, token: Int, siteID: String, generation: Int) async {
        do {
            let response = try await api.fetchEvCalendarTrips(siteID: siteID)
            // Only the newest request, for the forecast still on screen, may publish or save.
            guard canApplyEvAnswer(siteID: siteID, generation: generation), token == evTripsRequest.token,
                  let current = loadedEvForecast, current.hasCalendars, current.generatedAt == key else {
                releaseEvTripsGate(key: key, token: token, generation: generation)
                return
            }
            evTrips = response.trips.map(EvSavedTrip.init)
            evTripsLoadedFor = key
            saveEvPlan(forecast: current)
        } catch {
            releaseEvTripsGate(key: key, token: token, generation: generation)
        }
    }

    /// A request that did not land must not leave the gate claiming trips were fetched for `key`.
    private func releaseEvTripsGate(key: String, token: Int, generation: Int) {
        if generation == siteGeneration, token == evTripsRequest.token, evTripsRequest.requestedFor == key {
            evTripsRequest.requestedFor = nil
        }
    }

    /// Refreshes the plan after the person's edits to this home's jobs, once the store has sent them all: a plan
    /// fetched while a car's new charge level was still on its way would answer from the old one. A home
    /// switched away from meanwhile is left alone.
    func refreshEvCalendarForecast(afterJobEditsIn store: LoadProfileStore, siteID: String) async {
        await store.waitUntilIdle()
        guard siteID == selectedSiteID else { return }
        await refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)
    }

    /// Asks for a new forecast when a plan the page shows has run out (a charge window ended, or a new day began
    /// in the site's zone). Once per ended plan: a new answer that has also run out isn't asked for again. It
    /// is shown as the estimate with the out-of-date notice rather than as gray blocks.
    func refetchExpiredEvForecast() async {
        guard canRequestAccountData, evCalendarAPI != nil,
              let expired = evForecastState.latestExpiredPlan(now: now()),
              evHandledExpiry.map({ expired > $0 }) ?? true else { return }
        // Claimed first so a second caller waits for this answer; given back if no answer came (cancelled, dropped).
        evHandledExpiry = expired
        let answered = await refreshEvCalendarForecast(bypassCooldown: true)
        guard answered, canRequestAccountData else {
            if evHandledExpiry == expired { evHandledExpiry = nil }
            return
        }
        if evForecastState.latestExpiredPlan(now: now()) != nil { evForecastRefreshFailed = true }
    }

    /// The launch site check failed (no network, say), so nothing can be fetched yet. Everything the page waits
    /// on settles as unavailable, so it shows the estimate or its saved plan with the notice rather than gray
    /// blocks: the solar forecast gives up checking, a car's forecast that is still waiting becomes a failed one,
    /// and the estimate stops waiting for readings that can't arrive. Recovery comes with `authenticationRestored`.
    /// After sign-out this does nothing.
    func launchSiteCheckFailed() {
        guard !requiresSignIn, !sessionVerified else { return }
        launchSiteCheckHasFailed = true
        refreshSettled = true
        // No bill and none coming: the screen says so rather than staying gray.
        if bill.response == nil { bill.isUnavailable = true }
        if solarForecastConnection == .checking { solarForecastConnection = .notConnected }
        guard evCalendarAPI != nil, case let .waiting(saved) = evForecastState else { return }
        evForecastState = .failed(saved: saved)
        evForecastRefreshFailed = true
    }

    /// A home switched to while the launch check is still failing is failed too, not left waiting.
    func reapplyLaunchSiteCheckFailure() {
        if launchSiteCheckHasFailed { launchSiteCheckFailed() }
    }

    /// The site check passed. After a failed launch check the page's lookups run again, solar and car forecast
    /// together; otherwise only a car forecast that was held back for the check is fetched.
    func resumeAfterSiteCheck() {
        guard launchSiteCheckHasFailed else { return fetchEvForecastHeldBackBySession() }
        launchSiteCheckHasFailed = false
        evForecastAwaitsSession = false
        if bill.response == nil { bill.isUnavailable = false }
        if solarForecastConnection == .notConnected { solarForecastConnection = .checking }
        Task { await loadTimingDetailAppeared(surface: nil) }
    }

    /// Runs the forecast fetch that had to wait for the site check, or retries one that failed because of it.
    func fetchEvForecastHeldBackBySession() {
        var failed = false
        if case .failed = evForecastState { failed = true }
        guard evForecastAwaitsSession || failed, evCalendarAPI != nil else { return }
        evForecastAwaitsSession = false
        Task { await refreshEvCalendarForecast(bypassCooldown: true) }
    }

    /// Whether the request was answered: the forecast applied or the failure recorded. False when it was held
    /// back, cancelled or dropped for a changed home, so a caller can try again.
    @discardableResult
    func refreshEvCalendarForecast(forceSync: Bool = false, bypassCooldown: Bool = false) async -> Bool {
        guard canRequestAccountData, let evCalendarAPI, !Task.isCancelled else { return false }
        if !forceSync, !bypassCooldown {
            if let lastLoaded = evCalendarLastLoadedAt, now().timeIntervalSince(lastLoaded) < 20 {
                await syncEvNotificationsIfNeeded()
                return false
            }
            if let inFlight = evCalendarTask {
                let answered = await inFlight.value
                return !Task.isCancelled && answered
            }
        }

        let siteID = selectedSiteID
        let generation = siteGeneration
        evCalendarTask?.cancel()
        evCalendarRequestToken += 1
        let token = evCalendarRequestToken
        let task = Task<Bool, Never> {
            await performEvCalendarForecast(
                api: evCalendarAPI, siteID: siteID, generation: generation, token: token, forceSync: forceSync)
        }
        evCalendarTask = task
        let answered = await task.value
        return !Task.isCancelled && answered
    }

    /// Runs the EV forecast fetch and publishes its result inside the coordinator-owned task so a
    /// cancelled caller (for example a rebuilt view) never drops a response another caller joined.
    private func performEvCalendarForecast(
        api: any EvCalendarAPI,
        siteID: String,
        generation: Int,
        token: Int,
        forceSync: Bool
    ) async -> Bool {
        defer {
            if evCalendarRequestToken == token { evCalendarTask = nil }
        }
        do {
            let forecast = forceSync
                ? try await api.syncEvCalendar(siteID: siteID, force: true)
                : try await api.fetchEvCalendarForecast(siteID: siteID, syncIfStale: true)
            guard canApplyEvAnswer(siteID: siteID, generation: generation), token == evCalendarRequestToken else {
                return false
            }
            await applyEvCalendarForecast(forecast, generation: generation)
            return true
        } catch is CancellationError {
            return false
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData,
                  token == evCalendarRequestToken else { return false }
            if loadedEvForecast == nil { evForecastState = .failed(saved: evSavedPlan) }
            evForecastRefreshFailed = true
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not load EV charging forecast."
            return true
        }
    }

    /// `generation` is the `siteGeneration` the caller's request began under, when it knows it. Without it the
    /// answer is still dropped after sign-out or for another home, but not across sign-out and sign-in again.
    func applyEvCalendarForecast(_ forecast: EvCalendarForecast, generation: Int? = nil) async {
        guard canRequestAccountData, forecast.siteId == selectedSiteID,
              generation.map({ $0 == siteGeneration }) ?? true else { return }
        evForecastState = .loaded(forecast)
        if !forecast.hasCalendars {
            dropEvTrips()
        }
        saveEvPlan(forecast: forecast)
        evCalendarLastLoadedAt = now()
        evCalendarError = nil
        evForecastRefreshFailed = false
        // Already asked once for this expiry: an answer that has also run out is a failure, not more waiting.
        if let expired = evForecastState.latestExpiredPlan(now: now()), let handled = evHandledExpiry,
           expired <= handled { evForecastRefreshFailed = true }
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
