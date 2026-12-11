import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Forgets the stops and lets an answer still on the wire go unheard. For sign-out, a home switch and a home
    /// without calendars.
    func dropEvMapStops() {
        evMapStops = nil
        evMapStopsRequest.reset()
    }

    /// For the full-screen map, which loads its own list: asks for the page's trips again if they failed, because
    /// the stops wait for them, and then for the stops. Both go through their usual gates.
    func refreshEvTripsAndMapStopsIfNeeded() async {
        await refreshEvTripsIfNeeded(force: false)
        await refreshEvMapStopsIfNeeded(force: false)
    }

    /// Fetches the stops for the trips' map. Asking is cheap by design, since a cold server cache downloads the
    /// calendar and geocodes every trip: one request at a time, an answer reused for 30 minutes, an early fetch
    /// only when a trip joins the plan or on `force`, and after a failure no new attempt for a few minutes (except
    /// on `force`). A failure keeps the stops already held. Waits for trips, so the stops are fetched for the plan
    /// on screen; a saved forecast proves nothing about today's trips.
    ///
    /// The coordinator owns the request, so a caller that is cancelled (its view's task restarting for another car)
    /// doesn't cancel it. A caller that finds one running waits for its answer, so it returns with the stops there.
    /// A forced one then asks again, because the running request may have begun before the change it was forced for.
    func refreshEvMapStopsIfNeeded(force: Bool) async {
        guard canRequestAccountData, let evCalendarAPI, let forecast = loadedEvForecast, forecast.hasCalendars,
              evTripsAreKnown else { return }
        if let running = evMapStopsRequest.task {
            let joined = evMapStopsRequest.token
            await running.value
            guard force else { return }
            // Any request begun since is new enough; several forced callers share the first one's.
            if evMapStopsRequest.token == joined { return await refreshEvMapStopsIfNeeded(force: true) }
            await evMapStopsRequest.task?.value
            return
        }
        let keys = EvMapStops.plannedKeys(of: evTrips)
        let started = now()
        if !force {
            if evMapStops?.isCurrent(for: keys, now: started) == true { return }
            if evMapStopsRequest.isWaitingToRetry(now: started) { return }
        }
        evMapStopsRequest.token += 1
        let token = evMapStopsRequest.token
        let siteID = selectedSiteID
        let generation = siteGeneration
        let task = Task {
            await fetchEvMapStops(
                api: evCalendarAPI, keys: keys, token: token, siteID: siteID, generation: generation)
        }
        evMapStopsRequest.task = task
        await task.value
    }

    private func fetchEvMapStops(
        api: any EvCalendarAPI, keys: Set<String>, token: Int, siteID: String, generation: Int
    ) async {
        do {
            let response = try await api.fetchEvTransientMapStops(siteID: siteID, date: nil)
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData,
                  token == evMapStopsRequest.token else {
                releaseEvMapStopsGate(token: token, generation: generation)
                return await askAgainIfPlanChanged(since: keys, token: token, generation: generation)
            }
            evMapStops = EvMapStops(home: response.home, stops: response.stops, fetchedAt: now(), plannedKeys: keys)
            evMapStopsRequest.task = nil
            evMapStopsRequest.lastFailureAt = nil
        } catch {
            guard generation == siteGeneration, token == evMapStopsRequest.token else { return }
            evMapStopsRequest.task = nil
            // A cancelled request is not the server's failure.
            if !(error is CancellationError) { evMapStopsRequest.lastFailureAt = now() }
        }
        await askAgainIfPlanChanged(since: keys, token: token, generation: generation)
    }

    /// A request that is running makes every other ask wait for it, so a plan that changed meanwhile would be left
    /// with stops fetched for the old one. When one ends (answered or failed) over a plan with trips it didn't
    /// fetch, ask once more through the normal gate: after a failure that waits for the retry interval, so it
    /// can't loop.
    private func askAgainIfPlanChanged(since keys: Set<String>, token: Int, generation: Int) async {
        guard generation == siteGeneration, token == evMapStopsRequest.token,
              !EvMapStops.plannedKeys(of: evTrips).isSubset(of: keys) else { return }
        await refreshEvMapStopsIfNeeded(force: false)
    }

    /// An answer that was dropped must not leave the gate closed for the newest request's state.
    private func releaseEvMapStopsGate(token: Int, generation: Int) {
        if generation == siteGeneration, token == evMapStopsRequest.token { evMapStopsRequest.task = nil }
    }
}
