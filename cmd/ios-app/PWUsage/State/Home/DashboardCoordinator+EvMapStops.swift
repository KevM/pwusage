import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Forgets the stops and lets an answer still on the wire go unheard. For sign-out, a home switch and a home
    /// without calendars.
    func dropEvMapStops() {
        evMapStops = nil
        evMapStopsRequest.reset()
    }

    /// Fetches the stops for the trips' map. Asking is cheap by design, since a cold server cache downloads the
    /// calendar and geocodes every trip: one request at a time, an answer reused for 30 minutes, an early fetch
    /// only when the set of planned trips changes or on `force`, and after a failure no new attempt for a few
    /// minutes (except on `force`). A failure keeps the stops already held. Waits for trips, so the stops are
    /// fetched for the plan on screen; a saved forecast proves nothing about today's trips.
    func refreshEvMapStopsIfNeeded(force: Bool) async {
        guard canRequestAccountData, let evCalendarAPI, let forecast = loadedEvForecast, forecast.hasCalendars,
              evTripsAreKnown, !evMapStopsRequest.isInFlight else { return }
        let keys = EvMapStops.plannedKeys(of: evTrips)
        let started = now()
        if !force {
            if evMapStops?.isCurrent(for: keys, now: started) == true { return }
            if evMapStopsRequest.isWaitingToRetry(now: started) { return }
        }
        evMapStopsRequest.token += 1
        evMapStopsRequest.isInFlight = true
        let token = evMapStopsRequest.token
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            let response = try await evCalendarAPI.fetchEvTransientMapStops(siteID: siteID, date: nil)
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData,
                  !Task.isCancelled, token == evMapStopsRequest.token else {
                releaseEvMapStopsGate(token: token, generation: generation)
                return
            }
            evMapStops = EvMapStops(home: response.home, stops: response.stops, fetchedAt: now(), plannedKeys: keys)
            evMapStopsRequest.isInFlight = false
            evMapStopsRequest.lastFailureAt = nil
        } catch {
            guard generation == siteGeneration, token == evMapStopsRequest.token else { return }
            evMapStopsRequest.isInFlight = false
            // A cancelled request is not the server's failure.
            if !(error is CancellationError) { evMapStopsRequest.lastFailureAt = now() }
        }
    }

    /// An answer that was dropped must not leave the gate closed for the newest request's state.
    private func releaseEvMapStopsGate(token: Int, generation: Int) {
        if generation == siteGeneration, token == evMapStopsRequest.token { evMapStopsRequest.isInFlight = false }
    }
}
