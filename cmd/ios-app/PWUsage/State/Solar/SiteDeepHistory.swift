import Foundation
import PWUsageCore

/// Loads a site's older history on the user's request, below the year the phone syncs and the
/// server onboards: newest to oldest in short slices, from where the server's history leaves off
/// (`SiteDeepHistoryStart`) to the site's history start. Dates the server's settled-year files already
/// brought to the phone are skipped without a fill. It makes no detection decisions; the server
/// owns those. The cursor moves only when a slice comes back `complete`, any other answer retries
/// the same slice, and a wait is returned for the caller to schedule.
@MainActor
final class SiteDeepHistory {
    enum PauseReason: String, Codable, Sendable { case reconnectTesla, signIn }

    typealias FinishReason = SiteHistoryFinishReason

    enum WaitReason: String, Codable, Sendable { case retrying, busy, teslaLimited }

    enum Outcome: Equatable, Sendable {
        case finished(FinishReason)
        case paused(PauseReason)
        /// Ask again no earlier than `until`.
        case waiting(until: Date, reason: WaitReason)
        case stopped
        /// The site's history is not available yet (no time zone).
        case unavailable
    }

    nonisolated static let maxSliceDays = 60
    nonisolated static let minSliceDays = 3
    /// Partial answers retried at once before backing off.
    static let partialRetries = 3

    /// `base` doubled for each attempt after the first, at most an hour.
    static func backoff(_ base: TimeInterval, attempt: Int) -> TimeInterval {
        min(base * pow(2, Double(max(attempt - 1, 0))), 3600)
    }

    private struct WalkContext {
        let scope: SolarForecastSiteScope
        let coverage: SiteDayYearCoverage
        let timeZone: TimeZone
    }

    private enum Step {
        case advanced
        case retryNow
        case stop(Outcome)
    }

    private struct SliceSizing {
        var days = SiteDeepHistory.maxSliceDays
        private var consecutiveComplete = 0

        mutating func recordComplete() {
            guard days < SiteDeepHistory.maxSliceDays else { return }
            consecutiveComplete += 1
            guard consecutiveComplete >= 2 else { return }
            days = min(days * 2, SiteDeepHistory.maxSliceDays)
            consecutiveComplete = 0
        }

        mutating func shrinkOnPartial() -> Bool {
            consecutiveComplete = 0
            guard days > SiteDeepHistory.minSliceDays else { return false }
            days = SiteDeepHistory.minSliceDays
            return true
        }

        mutating func resetToMin() {
            consecutiveComplete = 0
            days = SiteDeepHistory.minSliceDays
        }
    }

    private let environment: any SiteDeepHistoryEnvironment
    private let store: SiteDeepHistoryStore
    private let now: () -> Date
    private var running: [SolarForecastSiteScope: Task<Outcome, Never>] = [:]
    /// Called after the site's progress is saved.
    var onProgress: ((SolarForecastSiteScope) -> Void)?

    init(
        environment: any SiteDeepHistoryEnvironment,
        store: SiteDeepHistoryStore = .shared,
        now: @escaping () -> Date = Date.init
    ) {
        self.environment = environment
        self.store = store
        self.now = now
    }

    /// Work through slices until the walk stops or waits. A second call for a site already running
    /// joins that run; a run that was cancelled is waited out and a wanted caller starts a fresh one.
    func run(scope: SolarForecastSiteScope) async -> Outcome {
        while let existing = running[scope] {
            let outcome = await existing.value
            if running[scope] == existing { running[scope] = nil }
            guard existing.isCancelled, !Task.isCancelled else { return outcome }
        }
        if Task.isCancelled { return .stopped }
        let task = Task { await self.perform(scope: scope) }
        running[scope] = task
        let outcome = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        if running[scope] == task { running[scope] = nil }
        return outcome
    }

    /// The user started loading (or continues): saved progress exists, active and not stopped, so the
    /// next activation carries on with it. Only a start creates it.
    func begin(scope: SolarForecastSiteScope) async {
        guard let zone = await environment.siteTimeZone(scope: scope),
              var progress = try? await start(scope: scope, timeZone: zone) else { return }
        if case .paused = progress.phase {
            progress.phase = .active
            progress.failures = 0
            progress.nextAttemptAt = nil
        }
        progress.userRequested = true
        try? await store.save(progress, scope: scope, userStopped: false)
        onProgress?(scope)
    }

    func markStopped(scope: SolarForecastSiteScope) async {
        try? await store.markStopped(scope: scope)
        onProgress?(scope)
    }

    /// Whether the user asked for this walk and it has work left to try: saved, active, not stopped.
    func isWanted(scope: SolarForecastSiteScope) async -> Bool {
        guard let progress = try? await store.progress(scope: scope) else { return false }
        return progress.userRequested && progress.phase == .active && !progress.userStopped
    }

    private func perform(scope: SolarForecastSiteScope) async -> Outcome {
        guard let zone = await environment.siteTimeZone(scope: scope) else { return .unavailable }
        var progress: SiteDeepHistoryProgress
        do { progress = try await start(scope: scope, timeZone: zone) } catch { return .unavailable }
        var sizing = SliceSizing()
        var coverage: SiteDayYearCoverage?
        while true {
            if (try? await store.progress(scope: scope))?.userStopped == true { return .stopped }
            if let blocked = blockedOutcome(progress) { return blocked }
            if coverage == nil { coverage = await loadCoverage(scope: scope, progress: &progress) }
            guard let slice = nextSlice(progress, sliceDays: sizing.days, timeZone: zone) else {
                progress.phase = .finished(.reachedHistoryStart)
                return await finish(progress, scope: scope)
            }
            let step = await advance(
                slice, in: WalkContext(scope: scope, coverage: coverage ?? .none, timeZone: zone),
                progress: &progress, sizing: &sizing)
            if case .stop(.stopped) = step { return .stopped }
            try? await store.save(progress, scope: scope)
            onProgress?(scope)
            switch step {
            case .stop(let outcome): return outcome
            case .retryNow, .advanced: continue
            }
        }
    }

    /// The saved walk, or a new one from where the server's history leaves off.
    private func start(scope: SolarForecastSiteScope, timeZone: TimeZone) async throws -> SiteDeepHistoryProgress {
        if let saved = try await store.progress(scope: scope) { return saved }
        let start = await SiteDeepHistoryStart(
            server: environment.serverSystem(scope: scope),
            today: SiteLocalDays.today(now: now(), timeZone: timeZone),
            syncedDays: SolarHistoryStore.syncedDays, timeZone: timeZone)
        return SiteDeepHistoryProgress(oldestChecked: start.oldestChecked, historyStart: start.historyStart)
    }

    private func blockedOutcome(_ progress: SiteDeepHistoryProgress) -> Outcome? {
        if Task.isCancelled { return .stopped }
        switch progress.phase {
        case .paused(let reason): return .paused(reason)
        case .finished(let reason): return .finished(reason)
        case .active: break
        }
        guard let next = progress.nextAttemptAt, next > now() else { return nil }
        return .waiting(until: next, reason: progress.waitReason ?? .retrying)
    }

    private func nextSlice(
        _ progress: SiteDeepHistoryProgress, sliceDays: Int, timeZone: TimeZone
    ) -> (from: String, days: Int)? {
        if let start = progress.historyStart, progress.oldestChecked <= start { return nil }
        guard let earliest = SiteLocalDays.adding(
            -sliceDays, to: progress.oldestChecked, timeZone: timeZone) else { return nil }
        let from = max(earliest, progress.historyStart ?? earliest)
        guard let days = SiteLocalDays.days(from: from, to: progress.oldestChecked, timeZone: timeZone), days > 0
        else { return nil }
        return (from, days)
    }

    /// Once per run, before the first slice: the year files, and where history starts if not known.
    private func loadCoverage(
        scope: SolarForecastSiteScope, progress: inout SiteDeepHistoryProgress
    ) async -> SiteDayYearCoverage {
        let coverage = await environment.yearFileCoverage(scope: scope)
        progress.historyStart = progress.historyStart ?? coverage.historyStart
        return coverage
    }

    /// Skip a slice the year files cover; fill any other.
    private func advance(
        _ slice: (from: String, days: Int), in context: WalkContext,
        progress: inout SiteDeepHistoryProgress, sizing: inout SliceSizing
    ) async -> Step {
        if let covered = coveredDays(slice, by: context.coverage, timeZone: context.timeZone) {
            return skip(slice, covered: covered, progress: &progress)
        }
        return await attempt(slice, scope: context.scope, progress: &progress, sizing: &sizing)
    }

    /// The slice's day count when a current year file holds every one of its dates, else nil.
    private func coveredDays(
        _ slice: (from: String, days: Int), by coverage: SiteDayYearCoverage, timeZone: TimeZone
    ) -> Int? {
        let dates = (0 ..< slice.days).compactMap { SiteLocalDays.adding($0, to: slice.from, timeZone: timeZone) }
        guard dates.count == slice.days, dates.allSatisfy(coverage.covers) else { return nil }
        return dates.count
    }

    /// A slice the year files already brought to the phone: no fill, so Tesla is not asked.
    private func skip(
        _ slice: (from: String, days: Int), covered: Int, progress: inout SiteDeepHistoryProgress
    ) -> Step {
        progress.oldestChecked = max(slice.from, progress.historyStart ?? slice.from)
        progress.daysLoaded += covered
        progress.failures = 0
        progress.nextAttemptAt = nil
        progress.waitReason = nil
        return .advanced
    }

    private func attempt(
        _ slice: (from: String, days: Int), scope: SolarForecastSiteScope,
        progress: inout SiteDeepHistoryProgress, sizing: inout SliceSizing
    ) async -> Step {
        do {
            let fill = try await environment.fill(siteID: scope.siteID, from: slice.from, days: slice.days)
            guard !Task.isCancelled else { return .stop(.stopped) }
            try await environment.storeDays(fill, scope: scope)
            guard !Task.isCancelled else { return .stop(.stopped) }
            progress.historyStart = fill.historyStart
            return record(fill.status, slice: slice, loaded: fill.days.count, progress: &progress, sizing: &sizing)
        } catch {
            return failed(error, progress: &progress)
        }
    }

    private func record(
        _ status: SiteDaysFill.Status, slice: (from: String, days: Int), loaded: Int,
        progress: inout SiteDeepHistoryProgress, sizing: inout SliceSizing
    ) -> Step {
        switch status {
        case .complete:
            progress.oldestChecked = max(slice.from, progress.historyStart ?? slice.from)
            progress.daysLoaded += loaded
            progress.failures = 0
            progress.nextAttemptAt = nil
            progress.waitReason = nil
            sizing.recordComplete()
            return .advanced
        case .partial:
            if sizing.shrinkOnPartial() { return .retryNow }
            progress.failures += 1
            guard progress.failures >= Self.partialRetries else { return .retryNow }
            let attempt = progress.failures - Self.partialRetries + 1
            return wait(.retrying, after: Self.backoff(60, attempt: attempt), progress: &progress)
        case .busy:
            sizing.resetToMin()
            progress.failures += 1
            let delay = min(Self.backoff(30, attempt: progress.failures), 900)
            return wait(.busy, after: delay, progress: &progress)
        }
    }

    /// Tesla's limit is kept on the walk itself: it runs for one site at a time, in the foreground.
    private func failed(_ error: any Error, progress: inout SiteDeepHistoryProgress) -> Step {
        if error is CancellationError || Task.isCancelled { return .stop(.stopped) }
        switch error {
        case SiteDaysFillError.rateLimited(let retryAt, _),
             SiteDaysFillError.teslaUnavailable(let retryAt):
            progress.nextAttemptAt = retryAt
            progress.waitReason = .teslaLimited
            return .stop(.waiting(until: retryAt, reason: .teslaLimited))
        case SiteDaysFillError.teslaReconnectRequired:
            progress.phase = .paused(.reconnectTesla)
            return .stop(.paused(.reconnectTesla))
        case PWUsageAPIError.signInRequired:
            progress.phase = .paused(.signIn)
            return .stop(.paused(.signIn))
        default:
            progress.failures += 1
            return wait(.retrying, after: Self.backoff(60, attempt: progress.failures),
                        progress: &progress)
        }
    }

    private func wait(
        _ reason: WaitReason, after delay: TimeInterval, progress: inout SiteDeepHistoryProgress
    ) -> Step {
        let until = now().addingTimeInterval(delay)
        progress.nextAttemptAt = until
        progress.waitReason = reason
        return .stop(.waiting(until: until, reason: reason))
    }

    private func finish(_ progress: SiteDeepHistoryProgress, scope: SolarForecastSiteScope) async -> Outcome {
        guard !Task.isCancelled, case .finished(let reason) = progress.phase else { return .stopped }
        try? await store.save(progress, scope: scope)
        onProgress?(scope)
        return .finished(reason)
    }
}
