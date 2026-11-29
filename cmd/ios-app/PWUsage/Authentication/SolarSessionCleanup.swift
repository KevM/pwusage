import Foundation
import PWUsageCore

@MainActor
protocol SolarForecastSessionCleanup: Sendable {
    func signOut() async throws
}

@MainActor
struct SolarSessionCleanup: SolarForecastSessionCleanup {
    var service: (any SolarForecastServing)?
    var historyStore: SolarHistoryStore = .shared
    var layoutRecordStore: SolarLayoutRecordStore = .shared
    var serverRecords: ServerSolarLayoutRecords = .shared
    var cloudSync: SolarLayoutCloudSync = .shared
    var uploadLedger: SolarSetupUploadLedger = .shared
    var onboardingStore: SiteHistoryOnboardingStore = .shared
    var deepHistoryStore: SiteDeepHistoryStore = .shared
    var dayLedgerStore: SiteHistoryDayLedgerStore = .shared
    var ratePlanTimelineStore: RatePlanTimelineStore = .shared
    var additionalCleanup: (@Sendable () async throws -> Void)?

    /// Runs behind the synchronization actor's cleanup barrier, so a replacement session
    /// cannot attach or write until every account file is gone. Every step runs even if
    /// an earlier one fails; a failure leaves the store closed until this is retried.
    func signOut() async throws {
        try await cloudSync.endSession { try await clearLocalData() }
    }

    private func clearLocalData() async throws {
        var firstError: (any Error)?
        let steps: [@Sendable () async throws -> Void] = [
            { try await service?.clearAccountData() },
            { try await historyStore.removeAll() },
            { try await layoutRecordStore.removeAll() },
            { try await serverRecords.removeAll() },
            { try await uploadLedger.removeAll() },
            { try await onboardingStore.removeAll() },
            { try await deepHistoryStore.removeAll() },
            { try await dayLedgerStore.removeAll() },
            { try await ratePlanTimelineStore.removeAll() },
            { try await additionalCleanup?() }
        ]
        for step in steps {
            do { try await step() } catch { firstError = firstError ?? error }
        }
        if let firstError { throw firstError }
    }
}
