import Foundation
import Observation
import PWUsageCore

/// Runs the on-device solar health pass for the active site, classifies findings and tracks
/// whether the user has seen new findings on the Solar System screen.
@MainActor
@Observable
final class SolarHealthModel {
    private static let seenKeyPrefix = "solarHealthSeenFindings."

    typealias PassRunner = @Sendable (
        SolarForecastSiteScope, SolarHistoryStore, SolarLayoutRecord, SolarHealthCache, Date
    ) async throws -> SolarHealthResult?

    private let history: SolarHistoryStore
    private let records: any SolarLayoutRecordSource
    private let cache: SolarHealthCache
    private let defaults: UserDefaults
    private let runner: PassRunner
    private let now: () -> Date

    @ObservationIgnored private var runTask: Task<Void, Never>?
    @ObservationIgnored private var runID: UInt64 = 0
    @ObservationIgnored private var lastAnalyzedSampleCount: Int?
    private(set) var scope: SolarForecastSiteScope?
    private(set) var report: SolarHealthReport?
    private(set) var result: SolarHealthResult?
    private(set) var isRunning = false
    private(set) var hasUnreadFinding = false

    init(
        history: SolarHistoryStore = .shared,
        records: any SolarLayoutRecordSource = ServerSolarLayoutRecords.shared,
        cache: SolarHealthCache = SolarHealthCache(),
        defaults: UserDefaults = .standard,
        runner: @escaping PassRunner = { scope, history, record, cache, now in
            try await SolarHealthPass.run(
                scope: scope, history: history, record: record, cache: cache, now: now)
        },
        now: @escaping () -> Date = Date.init
    ) {
        self.history = history
        self.records = records
        self.cache = cache
        self.defaults = defaults
        self.runner = runner
        self.now = now
    }

    func activate(scope next: SolarForecastSiteScope) {
        if scope == next {
            if runTask == nil { reload() }
            return
        }
        runTask?.cancel()
        runTask = nil
        scope = next
        report = nil
        result = nil
        lastAnalyzedSampleCount = nil
        hasUnreadFinding = false
        reload()
    }

    func reloadIfNeeded() async {
        guard let scope, !isRunning else { return }
        if report == nil {
            reload()
            return
        }
        let currentCount = (try? await history.allSamples(scope: scope).count) ?? 0
        if lastAnalyzedSampleCount != currentCount {
            reload()
        }
    }

    func reload() {
        guard let scope else { return }
        runTask?.cancel()
        runID &+= 1
        let id = runID
        isRunning = true
        runTask = Task { [weak self] in
            await self?.perform(scope: scope, runID: id)
        }
    }

    func markFindingsSeen() {
        guard let scope, let report else { return }
        let ids = report.visibleFindings.map(\.id)
        defaults.set(ids, forKey: Self.seenKeyPrefix + scope.storageHash)
        hasUnreadFinding = false
    }

    func end() {
        runID &+= 1
        runTask?.cancel()
        runTask = nil
        scope = nil
        report = nil
        result = nil
        lastAnalyzedSampleCount = nil
        isRunning = false
        hasUnreadFinding = false
    }

    func forget(scope target: SolarForecastSiteScope) async {
        if scope == target { end() }
        try? cache.remove(scope: target)
        defaults.removeObject(forKey: Self.seenKeyPrefix + target.storageHash)
    }

    private func perform(scope target: SolarForecastSiteScope, runID id: UInt64) async {
        defer {
            if scope == target, runID == id {
                isRunning = false
                runTask = nil
            }
        }
        let sampleCount = (try? await history.allSamples(scope: target).count) ?? 0
        guard let record = try? await records.record(scope: target),
              let result = try? await runner(target, history, record, cache, now()),
              !Task.isCancelled, scope == target, runID == id else {
            return
        }
        let classified = SolarHealthClassifier.classify(
            result, manual: record.manualLayout, now: now(), rainDays: result.weather.rainDays)
        lastAnalyzedSampleCount = sampleCount
        self.result = result
        report = classified
        let seen = Set(defaults.stringArray(forKey: Self.seenKeyPrefix + target.storageHash) ?? [])
        hasUnreadFinding = classified.visibleFindings.contains { !seen.contains($0.id) }
    }
}
