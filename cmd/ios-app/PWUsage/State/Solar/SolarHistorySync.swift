import Foundation
import PWUsageCore

/// Brings the selected site's recent solar history to the phone for the forecast, Solar Health and
/// Savings. A second call for the same site joins the sync already running, and a sync that finds
/// history disabled says so through `onHistoryDisabled`.
@MainActor
final class SolarHistorySync {
    let history: SolarHistoryStore
    private let api: any MobileSolarHistoryDataAPI
    private let now: () -> Date
    private var inFlight: (scope: SolarForecastSiteScope, task: Task<SolarHistorySyncResult, Error>)?
    var onHistoryDisabled: ((SolarForecastSiteScope) -> Void)?

    init(history: SolarHistoryStore, api: any MobileSolarHistoryDataAPI, now: @escaping () -> Date = Date.init) {
        self.history = history
        self.api = api
        self.now = now
    }

    /// Nil when the sync failed or was cancelled.
    @discardableResult
    func sync(scope: SolarForecastSiteScope) async -> SolarHistorySyncResult? {
        if let current = inFlight, current.scope == scope {
            return try? await current.task.value
        }
        let task = Task { try await history.sync(scope: scope, api: api, now: now()) }
        inFlight = (scope: scope, task: task)
        defer {
            if inFlight?.task == task { inFlight = nil }
        }
        do {
            let result = try await task.value
            if case .disabled = result { onHistoryDisabled?(scope) }
            return result
        } catch {
            return nil
        }
    }

    /// Sign-out or a change of site: the running sync stops.
    func cancel() {
        inFlight?.task.cancel()
        inFlight = nil
    }
}
