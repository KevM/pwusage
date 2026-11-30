import Foundation
import Observation
import PWUsageCore

/// The selected site's onboarding progress and reveal, as the server reports them. The server runs
/// onboarding; the phone only reads it, and nudges it while someone watches.
///
/// Reads: on activation and when watching starts, at most once per five minutes; while watching an
/// active onboarding, every 30 seconds (the cache sends `If-None-Match`). Nudges: only while watching,
/// in the loading or waiting phase, once the server's next attempt time has passed, at most once a
/// minute, and never before a 529's `Retry-After`.
@MainActor
@Observable
final class SolarSetupProgressModel {
    static let watchInterval: TimeInterval = 30
    static let nudgeInterval: TimeInterval = 60
    static let readMaxAge: TimeInterval = 300

    /// The reveal as this phone shows it, so a refresh never ends one mid-way or sends a second ack.
    private enum Reveal: Equatable {
        case none
        /// Shown until acknowledged, even if the server stops owing it while someone watches.
        case owed
        case acknowledging
        /// The server's flag is ignored until it reads false; a failed ack is retried on the next read.
        case acknowledged(needsRetry: Bool)
    }

    private(set) var status: SiteHistoryStatus?

    @ObservationIgnored private let records: ServerSolarLayoutRecords
    @ObservationIgnored private let api: (any SolarSetupAPI)?
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private let sleep: (TimeInterval) async throws -> Void
    @ObservationIgnored private let calendar = Calendar.current
    @ObservationIgnored private var scope: SolarForecastSiteScope?
    @ObservationIgnored private var system: ServerSolarSystem?
    @ObservationIgnored private var isWatching = false
    @ObservationIgnored private var loop: (id: UUID, task: Task<Void, Never>)?
    @ObservationIgnored private var nextNudgeAt = Date.distantPast
    @ObservationIgnored private var reveal = Reveal.none
    @ObservationIgnored private var isReplayingReveal = false
    /// Moved by a scope change or `stop()`, so older work cannot land on the new scope.
    @ObservationIgnored private var generation = 0

    init(
        records: ServerSolarLayoutRecords, api: (any SolarSetupAPI)?, now: @escaping () -> Date = Date.init,
        sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    ) {
        self.records = records
        self.api = api
        self.now = now
        self.sleep = sleep
        let onChange: @Sendable (SolarForecastSiteScope) -> Void = { [weak self] scope in
            Task { @MainActor [weak self] in await self?.recordsChanged(scope) }
        }
        Task { await records.addOnChange(onChange) }
    }

    /// Foreground or a site change: show the cached copy, then read it unless it is fresh.
    func activate(scope: SolarForecastSiteScope) {
        if self.scope != scope {
            reset()
            self.scope = scope
        }
        let generation = generation
        Task {
            await reload(generation)
            await refresh(maxAge: Self.readMaxAge, generation: generation)
        }
        startLoop()
    }

    /// Solar System or the banner is on screen, in the foreground.
    func setWatching(_ watching: Bool) {
        guard watching != isWatching else { return }
        isWatching = watching
        if watching {
            startLoop()
        } else {
            loop?.task.cancel()
            loop = nil
            rebuild()
        }
    }

    /// The found system has been seen: tell the server once per owed reveal.
    func acknowledgeReveal() {
        isReplayingReveal = false
        guard reveal == .owed else { return rebuild() }
        reveal = .acknowledging
        rebuild()
        let generation = generation
        Task { await refresh(maxAge: 0, generation: generation, acknowledging: true) }
    }

    /// Debug's "Forget onboarding progress": the server starts the site again.
    func restart() {
        guard let scope else { return }
        let generation = generation
        Task {
            try? await records.restartOnboarding(scope: scope)
            guard generation == self.generation else { return }
            nextNudgeAt = .distantPast
            await reload(generation)
        }
    }

    /// Sign-out: nothing shown, nothing read.
    func stop() {
        reset()
        isWatching = false
    }

    #if DEBUG
        /// Plays the reveal again here only; the server's flag is untouched.
        func replayReveal() {
            isReplayingReveal = true
            rebuild()
        }
    #endif

    // MARK: - Private

    private func reset() {
        generation += 1
        loop?.task.cancel()
        loop = nil
        scope = nil
        system = nil
        status = nil
        reveal = .none
        isReplayingReveal = false
        nextNudgeAt = .distantPast
    }

    private func recordsChanged(_ changed: SolarForecastSiteScope) async {
        guard changed == scope else { return }
        await reload(generation)
    }

    private func startLoop() {
        guard isWatching, loop == nil, scope != nil else { return }
        let generation = generation
        let id = UUID()
        let task = Task { [weak self] in
            await self?.watch(generation)
            if let self, loop?.id == id { loop = nil }
        }
        loop = (id, task)
    }

    private func watch(_ generation: Int) async {
        await refresh(maxAge: Self.readMaxAge, generation: generation)
        while !Task.isCancelled, isWatching, generation == self.generation {
            await nudgeIfDue(generation)
            // With nothing cached, a failed read is no sign onboarding is over: try again.
            let unread = system == nil && api != nil
            guard unread || system?.presentation.needsWatching == true else { return }
            do { try await sleep(Self.watchInterval) } catch { return }
            guard !Task.isCancelled, generation == self.generation else { return }
            await refresh(maxAge: 0, generation: generation)
        }
    }

    private func nudgeIfDue(_ generation: Int) async {
        guard let api, let scope, let system, isWatching else { return }
        guard [.loading, .waiting].contains(system.presentation.phase) else { return }
        let now = now()
        guard now >= nextNudgeAt else { return }
        if let nextAttempt = system.onboarding?.nextAttemptAt, nextAttempt > now { return }
        nextNudgeAt = now.addingTimeInterval(Self.nudgeInterval)
        let answer = try? await api.nudgeOnboarding(siteID: scope.siteID)
        guard generation == self.generation, case .rateLimited(let wait)? = answer else { return }
        nextNudgeAt = max(nextNudgeAt, now.addingTimeInterval(wait))
    }

    private func refresh(maxAge: TimeInterval, generation: Int, acknowledging: Bool = false) async {
        guard let scope, generation == self.generation else { return }
        var acknowledges = acknowledging
        if reveal == .acknowledged(needsRetry: true) {
            reveal = .acknowledging
            acknowledges = true
        }
        do {
            try await records.refresh(
                scope: scope, acknowledgingReveal: acknowledges, maxAge: acknowledges ? 0 : maxAge)
            if acknowledges, generation == self.generation { reveal = .acknowledged(needsRetry: false) }
        } catch {
            if acknowledges, generation == self.generation { reveal = .acknowledged(needsRetry: true) }
        }
        await reload(generation)
    }

    private func reload(_ generation: Int) async {
        guard let scope else { return }
        let system = await records.system(scope: scope)
        guard generation == self.generation, scope == self.scope else { return }
        self.system = system
        rebuild()
        if system?.presentation.needsWatching == true { startLoop() }
    }

    private func rebuild() {
        guard let scope, let system else {
            if status != nil { status = nil }
            return
        }
        let server = SiteHistoryStatus(scope: scope, server: system, siteID: scope.siteID, calendar: calendar)
        let serverOwes = server.isRevealOwed
        switch reveal {
        case .none: if serverOwes { reveal = .owed }
        case .owed: if !serverOwes, !isWatching { reveal = .none }
        case .acknowledging: break
        case .acknowledged: if !serverOwes { reveal = .none }
        }
        let next = server.revealing(reveal == .owed || isReplayingReveal)
        if status != next { status = next }
    }
}
