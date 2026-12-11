import Foundation
import PWUsageCore

@MainActor
protocol SolarForecastSessionCleanup: Sendable {
    func signOut() async throws
}

@MainActor
final class SolarSessionCleanup: SolarForecastSessionCleanup {
    private let service: (any SolarForecastServing)?
    private let historyStore: SolarHistoryStore
    private let serverRecords: ServerSolarLayoutRecords
    private let deepHistoryStore: SiteDeepHistoryStore
    private let ratePlanTimelineStore: RatePlanTimelineStore
    private let evPlanStore: EvPlanStore
    private var inFlight: Task<Result<Void, any Error>, Never>?
    var additionalCleanup: (@Sendable () async throws -> Void)?

    init(
        service: (any SolarForecastServing)? = nil,
        historyStore: SolarHistoryStore = .shared,
        serverRecords: ServerSolarLayoutRecords = .shared,
        deepHistoryStore: SiteDeepHistoryStore = .shared,
        ratePlanTimelineStore: RatePlanTimelineStore = .shared,
        evPlanStore: EvPlanStore = .shared
    ) {
        self.service = service
        self.historyStore = historyStore
        self.serverRecords = serverRecords
        self.deepHistoryStore = deepHistoryStore
        self.ratePlanTimelineStore = ratePlanTimelineStore
        self.evPlanStore = evPlanStore
    }

    /// Overlapping sign-outs and retries wait for the same cleanup before a new account can load.
    func signOut() async throws {
        if let inFlight { return try await inFlight.value.get() }
        let task = Task<Result<Void, any Error>, Never> {
            do {
                try await removeAccountFiles()
                return .success(())
            } catch {
                return .failure(error)
            }
        }
        inFlight = task
        defer { inFlight = nil }
        try await task.value.get()
    }

    /// Every cleanup step runs. The first failure is reported so the next authorization can retry.
    private func removeAccountFiles() async throws {
        var firstError: (any Error)?
        let steps: [@MainActor () async throws -> Void] = [
            { try await self.service?.clearAccountData() },
            { try await self.historyStore.removeAll() },
            { try await self.serverRecords.removeAll() },
            { try await self.deepHistoryStore.removeAll() },
            { try await self.ratePlanTimelineStore.removeAll() },
            { try SolarAnalysisStore.shared.removeAll() },
            { try self.evPlanStore.removeAll() },
            { try await self.additionalCleanup?() }
        ]
        for step in steps {
            do { try await step() } catch { firstError = firstError ?? error }
        }
        if let firstError { throw firstError }
    }
}
