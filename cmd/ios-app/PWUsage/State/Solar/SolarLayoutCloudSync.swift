import CloudKit
import Foundation
import PWUsageCore

protocol SolarLayoutSyncing: AnyObject, Sendable {
    /// `session` is the authority captured when the save committed, never the current one.
    func recordChanged(_ scope: SolarForecastSiteScope, session: SolarCloudSession) async
}

/// The single owner of the one-time iCloud read of solar layout records. Since the server became the
/// source of truth this never uploads: it fetches once so the phone can send what iCloud held to the
/// server (`SolarSetupMigration`), and applies what it fetches to the local record store.
///
/// It separates three identities. It separates three
/// identities: the persisted account scope, the in-process session authority, and the
/// engine token of one CloudKit attempt. Every continuation after a suspension proves
/// ownership through `owns(_:)` or `session(owning:)` before it mutates anything.
/// See docs/plans/2026-11-01-solar-cloud-lifecycle-spec.md.
actor SolarLayoutCloudSync: SolarLayoutSyncing {
    static let shared = SolarLayoutCloudSync()

    private enum InitialFetch { case pending, finished }

    private enum Phase {
        case inactive
        /// Binding the record store and recovering unsynced saves; joiners wait.
        case activating(SolarCloudSession, Task<Void, Never>)
        case active(SolarCloudSession)
        case ending(Task<Void, any Error>)
        case cleanupFailed
    }

    /// Engine states within an active session. `offline` is authorized and keeps pending work.
    private enum Engine {
        case offline
        case starting(SolarCloudEngineToken)
        case running(SolarCloudEngineToken, any SolarCloudEngine, SolarCloudEngineDelegate)

        var token: SolarCloudEngineToken? {
            switch self {
            case .offline: nil
            case .starting(let token), .running(let token, _, _): token
            }
        }
    }

    nonisolated let sessions = SolarCloudSessionIssuer()
    private let store: SolarLayoutRecordStore
    private let transport: SolarCloudTransport?
    private let files: SolarCloudSyncFiles
    private let initialFetchTimeout: Duration
    private var initialFetch = InitialFetch.pending
    private var initialFetchWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]
    private var phase: Phase = .inactive
    private var engine: Engine = .offline
    private var phaseWaiters: [CheckedContinuation<Void, Never>] = []
    private var onRemoteRecordApplied: (@Sendable (SolarForecastSiteScope, SolarCloudSession) -> Void)?

    init(
        store: SolarLayoutRecordStore = .shared,
        fileManager: FileManager = .default,
        userDefaults: UserDefaults = .standard,
        stateURL: URL? = nil,
        transport: SolarCloudTransport? = .live(containerIdentifier: "iCloud.fm.rodeo.pwusage"),
        initialFetchTimeout: Duration = .seconds(20)
    ) {
        self.store = store
        self.transport = transport
        self.initialFetchTimeout = initialFetchTimeout
        let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory
        let baseDir = appSupport.appendingPathComponent("SolarLayout", isDirectory: true)
        files = SolarCloudSyncFiles(
            fileManager: fileManager,
            userDefaults: userDefaults,
            stateURL: stateURL ?? baseDir.appendingPathComponent("sync-engine-state.json")
        )
    }

    var isStarted: Bool {
        if case .running = engine { return true }
        return false
    }

    var currentEngineToken: SolarCloudEngineToken? { engine.token }

    nonisolated func issueSession(accountScopeID: String) -> SolarCloudSession {
        sessions.issue(accountScopeID: accountScopeID)
    }

    func setOnRemoteRecordApplied(_ handler: (@Sendable (SolarForecastSiteScope, SolarCloudSession) -> Void)?) {
        onRemoteRecordApplied = handler
    }

    // MARK: - Session lifecycle

    /// Idempotent for the current session. A replacement waits for the previous
    /// session's cleanup barrier, then binds the record store and recovers local
    /// saves whose notifications never arrived, including from an earlier process.
    func activate(_ requested: SolarCloudSession) async -> SolarCloudActivation {
        while true {
            guard requested.isValid else { return .rejected }
            switch phase {
            case .ending(let barrier):
                _ = await barrier.result
            case .cleanupFailed:
                return .cleanupRequired
            case .activating(let current, let binding) where current === requested:
                await binding.value
            case .active(let current) where current === requested:
                return .active
            case .activating(let current, _) where current.isValid, .active(let current) where current.isValid:
                return .rejected
            case .activating, .active:
                // Revoked by app teardown; its sign-out cleanup is on the way.
                await withCheckedContinuation { phaseWaiters.append($0) }
            case .inactive:
                let binding = Task { await self.bind(requested) }
                transition(to: .activating(requested, binding))
                await binding.value
            }
        }
    }

    /// Publishes `.active` only after the store is bound, then recovers unsynced saves.
    private func bind(_ session: SolarCloudSession) async {
        await store.bind(session, to: self)
        guard session.isValid, case .activating(let current, _) = phase, current === session else { return }
        transition(to: .active(session))
    }

    /// Ends the session: revokes every issued session and the engine before the first
    /// suspension, then runs destructive cleanup exactly once. Concurrent requests join
    /// the barrier. After a failure, nothing may activate until a later call retries.
    /// This is the account-wide sign-out wipe, so it is deliberately not token-scoped.
    func endSession(cleanup: @escaping @MainActor @Sendable () async throws -> Void) async throws {
        sessions.revokeAll()
        if case .ending(let barrier) = phase { return try await barrier.value }
        abandonEngine()
        let barrier = Task { try await self.clearSession(cleanup) }
        transition(to: .ending(barrier))
        try await barrier.value
    }

    private func clearSession(_ cleanup: @MainActor @Sendable () async throws -> Void) async throws {
        await store.close()
        var firstError: (any Error)?
        resetInitialFetch()
        do { try files.removeAll() } catch { firstError = error }
        do { try await cleanup() } catch { firstError = firstError ?? error }
        transition(to: firstError == nil ? .inactive : .cleanupFailed)
        if let firstError { throw firstError }
    }

    private func transition(to next: Phase) {
        phase = next
        let waiters = phaseWaiters
        phaseWaiters.removeAll()
        waiters.forEach { $0.resume() }
    }

    private func owns(_ session: SolarCloudSession) -> Bool {
        guard session.isValid, case .active(let current) = phase else { return false }
        return current === session
    }

    // MARK: - Engine lifecycle

    /// Starts one CloudKit attempt for the session. Concurrent requests coalesce on the
    /// attempt in progress; a failed attempt returns to authorized offline for retry.
    func start(session requested: SolarCloudSession) async {
        guard !Task.isCancelled, requested.isValid else { return }
        guard await activate(requested) == .active, !Task.isCancelled, owns(requested) else { return }
        guard case .offline = engine, let transport else { return }
        let token = SolarCloudEngineToken()
        engine = .starting(token)
        requested.attach(token)
        do {
            let status = try await transport.accountStatus()
            guard isStarting(token, for: requested), status == .available else { return releaseEngine(token) }
        } catch {
            return releaseEngine(token)
        }
        let delegate = SolarCloudEngineDelegate(owner: self, token: token)
        let cloud = transport.makeEngine(files.loadState(), delegate)
        engine = .running(token, cloud, delegate)
        // CKSyncEngine retries failed fetches itself; the attempt stays running.
        try? await cloud.fetchChanges()
        finishInitialFetch()
    }

    /// Returns once the first iCloud fetch has finished or failed, at once when there is no iCloud
    /// transport or it already did, and after `initialFetchTimeout` whatever the engine is doing,
    /// so a stalled fetch never holds back the upload of what the phone already has.
    func awaitInitialFetch() async {
        guard transport != nil, initialFetch == .pending else { return }
        let id = UUID()
        let timeout = initialFetchTimeout
        let timer = Task { [weak self] in
            try await Task.sleep(for: timeout)
            await self?.resumeInitialFetchWaiter(id)
        }
        await withCheckedContinuation { continuation in
            initialFetchWaiters[id] = continuation
        }
        timer.cancel()
    }

    private func resumeInitialFetchWaiter(_ id: UUID) {
        initialFetchWaiters.removeValue(forKey: id)?.resume()
    }

    private func finishInitialFetch() {
        initialFetch = .finished
        let waiters = initialFetchWaiters
        initialFetchWaiters.removeAll()
        waiters.values.forEach { $0.resume() }
    }

    /// A new account's session reads iCloud afresh.
    private func resetInitialFetch() {
        initialFetch = .pending
        let waiters = initialFetchWaiters
        initialFetchWaiters.removeAll()
        waiters.values.forEach { $0.resume() }
    }

    /// Ends the current CloudKit attempt only. The session and its pending changes remain.
    func stopEngine() {
        guard let token = engine.token else { return }
        releaseEngine(token)
    }

    private func isStarting(_ token: SolarCloudEngineToken, for session: SolarCloudSession) -> Bool {
        guard !Task.isCancelled, owns(session), case .starting(let current) = engine else { return false }
        return current == token
    }

    /// Token-scoped, so an old attempt resuming late cannot release its replacement.
    private func releaseEngine(_ token: SolarCloudEngineToken) {
        guard engine.token == token else { return }
        abandonEngine()
        finishInitialFetch()
    }

    /// Synchronous, so engine authority changes within one actor turn. Local cleanup
    /// never waits on transport cancellation.
    private func abandonEngine() {
        if case .active(let session) = phase, let token = engine.token {
            session.detach(token)
        }
        if case .running(_, let cloud, _) = engine {
            Task { await cloud.cancelOperations() }
        }
        engine = .offline
    }

    /// The session that owns a running attempt, or nil once the token is obsolete.
    private func session(owning token: SolarCloudEngineToken) -> SolarCloudSession? {
        guard case .active(let session) = phase, session.isValid,
              case .running(let current, _, _) = engine, current == token else { return nil }
        return session
    }

    private func runningEngine(_ token: SolarCloudEngineToken) -> (any SolarCloudEngine)? {
        guard session(owning: token) != nil, case .running(_, let cloud, _) = engine else { return nil }
        return cloud
    }

    // MARK: - Local changes

    /// iCloud is read-only now: a local save never reaches CloudKit.
    func recordChanged(_ scope: SolarForecastSiteScope, session origin: SolarCloudSession) async {}

    private func fetchChanges(_ token: SolarCloudEngineToken) async {
        guard let cloud = runningEngine(token) else { return }
        await Task.detached { try? await cloud.fetchChanges() }.value
    }

    // MARK: - Engine events

    func handle(_ event: CKSyncEngine.Event, token: SolarCloudEngineToken) async {
        guard session(owning: token) != nil else { return }
        switch event {
        case .stateUpdate(let update):
            saveState(update.stateSerialization)
        case .accountChange(let change):
            await handleAccountChange(change.changeType, token: token)
        case .fetchedRecordZoneChanges(let fetched):
            await applyFetchedRecords(fetched.modifications.map(\.record), token: token)
        default:
            break
        }
    }

    func handleAccountChange(
        _ type: CKSyncEngine.Event.AccountChange.ChangeType, token: SolarCloudEngineToken
    ) async {
        switch type {
        case .signOut, .switchAccounts:
            // Losing iCloud is not an app sign-out: keep the session and its offline work.
            releaseEngine(token)
        case .signIn:
            Task { await self.fetchChanges(token) }
        @unknown default:
            break
        }
    }

    /// Remote records apply only while `token` owns a running engine; the store
    /// revalidates the same token at its write boundary.
    func applyFetchedRecords(_ records: [CKRecord], token: SolarCloudEngineToken) async {
        for record in records {
            guard session(owning: token) != nil else { return }
            guard let (scope, remote) = SolarLayoutCloudRecordSerializer.parseRecord(record),
                  let outcome = try? await store.applyRemoteRecord(remote, scope: scope, from: self, engine: token)
            else { continue }
            guard let session = session(owning: token) else { return }
            outcome.appliedScopes.forEach { onRemoteRecordApplied?($0, session) }
        }
    }

    // MARK: - Metadata

    private func saveState(_ serialization: CKSyncEngine.State.Serialization) {
        try? files.saveState(serialization)
    }
}
