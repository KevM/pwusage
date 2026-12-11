import Combine
import Foundation

/// One site's Smart Shift Jobs: the server's list, shown at once from the last saved copy and changed
/// optimistically. Edits show immediately, queue behind earlier ones and roll back if the server refuses
/// them; `JobsSyncState` holds those rules and the store drives them against a `SmartShiftJobsTransport`.
/// Which Job is selected is not one of those edits: it belongs to this phone (`JobPickStore`).
@MainActor
public final class LoadProfileStore: ObservableObject {
    /// The key the Jobs lived under before they moved to the server. The app deletes it and never reads it.
    public static let legacyStorageKey = "pwusage.loadProfiles.v1"
    /// How long a fetched or cached list counts as fresh for `refreshIfStale()`.
    public static let refreshInterval: TimeInterval = 60
    public static let saveFailureMessage = "Couldn't save. Check your connection and try again."

    // All seeded example values live in `LoadProfileDefaults` so Wasm and iOS share one source.
    public typealias Defaults = LoadProfileDefaults

    public let siteID: String
    @Published public private(set) var profiles: [LoadProfile] = []
    @Published public private(set) var selectedProfileID: String?
    @Published public private(set) var loadState: JobsLoadState
    /// Readable text for the last failed write; the view clears it after showing it.
    @Published public var lastError: String?
    /// The last car whose current level the person set here, and how many such edits there have been. A plan
    /// made before the edit doesn't know the level.
    @Published public private(set) var lastLevelEdit: LevelEdit?
    public let chargeSource: any CarChargeSource

    public struct LevelEdit: Equatable, Sendable {
        public let jobID: String
        let count: Int
    }

    private let transport: any SmartShiftJobsTransport
    private let cache: SiteJobsCache
    private let picks: JobPickStore
    private let now: @Sendable () -> Date
    private var state: JobsSyncState
    private var lastSyncedAt: Date?
    /// Fetches still running, and the number of the newest; only the newest may publish its answer.
    private var fetchesInFlight = 0
    private var latestFetch = 0
    /// Set once the session ends: late answers are dropped and nothing new is sent or saved.
    private var isInvalidated = false
    /// Bumped by every write and reply, so a fetch that started before one is not allowed to overwrite it.
    private var writeGeneration = 0
    private var drainTask: Task<Void, Never>?
    private var waiters: [Int: CheckedContinuation<SiteJobsResult, any Error>] = [:]

    public init(
        siteID: String, transport: any SmartShiftJobsTransport, cache: SiteJobsCache, picks: JobPickStore,
        chargeSource: any CarChargeSource = ManualCarChargeSource(), now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.siteID = siteID
        self.transport = transport
        self.cache = cache
        self.picks = picks
        self.chargeSource = chargeSource
        self.now = now
        if let cached = cache.load(siteID: siteID) {
            state = JobsSyncState(confirmed: SiteJobsSnapshot(jobs: cached.jobs))
            lastSyncedAt = cached.savedAt
            loadState = .loaded
        } else {
            state = JobsSyncState()
            loadState = .loading
        }
        publish()
    }

    public func profile(id: String) -> LoadProfile? {
        profiles.first { $0.id == id }
    }

    public var carProfiles: [LoadProfile] { profiles.filter { $0.kind == .car } }

    /// False when the charge comes from somewhere other than the person, so the app shouldn't offer to edit it.
    public var canEditCharge: Bool { chargeSource.isManual }

    // MARK: Fetching

    /// Fetches unless a fetch or the cache is less than `refreshInterval` old, or one is already running.
    /// Ends this store with the session: cancels queued writes, fails awaited ones, and drops any answer
    /// still on its way, so a reply arriving after sign-out can't save the account's Jobs again.
    public func invalidate() {
        isInvalidated = true
        drainTask?.cancel()
        let pending = waiters
        waiters.removeAll()
        for waiter in pending.values {
            waiter.resume(throwing: CancellationError())
        }
    }

    public func refreshIfStale() async {
        if let lastSyncedAt, now().timeIntervalSince(lastSyncedAt) < Self.refreshInterval { return }
        guard fetchesInFlight == 0 else { return }
        await refresh()
    }

    public func refresh() async {
        guard !isInvalidated else { return }
        fetchesInFlight += 1
        defer { fetchesInFlight -= 1 }
        latestFetch += 1
        let fetch = latestFetch
        let generation = writeGeneration
        do {
            let jobs = try await transport.fetchJobs(siteID: siteID)
            // A newer fetch answers for itself; an older answer arriving last must not replace it.
            guard !isInvalidated, fetch == latestFetch else { return }
            // A write that began or finished while this was in flight makes the answer possibly stale.
            guard generation == writeGeneration, state.fetched(jobs) else {
                // Discarded as possibly stale. If nothing has loaded yet (a first write failed), the
                // screen would wait forever, so ask again once the writes are answered.
                await drainTask?.value
                if loadState == .loading { await refresh() }
                return
            }
            cache.save(jobs, siteID: siteID, at: now())
            lastSyncedAt = now()
            loadState = .loaded
            publish()
        } catch is CancellationError {
            return
        } catch {
            guard !isInvalidated, fetch == latestFetch else { return }
            loadState = state.displayed == nil ? .failed : .showingCached
        }
    }

    // MARK: Awaited writes

    /// Adds a Job and returns it as the server saved it. Queued behind any pending edits.
    @discardableResult
    public func addProfile(_ new: NewProfile) async throws -> LoadProfile {
        var normalized = new
        normalized.name = JobGlyphs.trimmedWhitespace(new.name)
        normalized.actionVerb = Self.trimmedOrNil(new.actionVerb)
        normalized.symbol = Self.trimmedOrNil(new.symbol)
        try Self.validate(LoadProfile(
            id: "", name: normalized.name, kind: normalized.kind, energyKwh: normalized.energyKwh,
            durationHours: normalized.durationHours, carSettings: normalized.carSettings, size: normalized.size))
        let result = try await sendAwaited(.create(normalized))
        guard let job = result.job else { throw PWUsageAPIError.invalidResponse }
        return job.profile
    }

    @discardableResult
    public func createCarProfile(name: String, settings: CarLoadSettings, symbol: String? = nil) async throws
        -> LoadProfile {
        guard let estimate = LoadTimingEstimator.carChargeEstimate(settings: settings) else {
            throw LoadProfileError.invalidProfile
        }
        // A car already at its target adds no energy; the stored fields only need to stay valid.
        return try await addProfile(NewProfile(
            name: name, kind: .car,
            energyKwh: estimate.batteryKwh > 0 ? estimate.batteryKwh : Defaults.carEnergyKwh,
            durationHours: estimate.batteryKwh > 0 ? estimate.durationHours : Defaults.carDurationHours,
            carSettings: settings, symbol: symbol))
    }

    public func duplicateProfile(id: String) async throws {
        guard profile(id: id) != nil else { throw LoadProfileError.profileNotFound }
        _ = try await sendAwaited(.duplicate(id: id))
    }

    // MARK: Optimistic writes

    public func editProfile(id: String, edit: ProfileEdit) throws {
        guard let current = profile(id: id) else { throw LoadProfileError.profileNotFound }
        let updated = current.applying(edit)
        try Self.validate(updated)
        enqueue(.update(id: id, edit: edit))
        if updated.carSettings?.initialStateOfCharge != current.carSettings?.initialStateOfCharge {
            noteLevelEdit(id)
        }
    }

    public func deleteProfile(id: String) throws {
        guard profile(id: id) != nil else { throw LoadProfileError.profileNotFound }
        enqueue(.delete(id: id))
    }

    /// Shows this Job on this phone. Nothing is sent: the pick is saved locally and no one else sees it.
    public func selectProfile(id: String) throws {
        guard profile(id: id) != nil else { throw LoadProfileError.profileNotFound }
        // The session is over: a pick would outlive the sign-out that cleared the picks.
        guard !isInvalidated else { return }
        picks.save(id, siteID: siteID)
        publish()
    }

    /// `shownCurrent` is the level the page showed when `current` was chosen, when that is not the saved one
    /// (an estimate). Choosing the saved level while the page shows another is a real edit, so it is sent.
    public func updateCarCharge(id: String, current: Double?, target: Double?, shownCurrent: Double? = nil) throws {
        guard let existing = profile(id: id) else { throw LoadProfileError.profileNotFound }
        guard existing.kind == .car, existing.carSettings != nil else { throw LoadProfileError.invalidProfile }
        let updated = existing.applyingQuickEdit(current: current, target: target)
        let currentDiffersFromShown = current.map { $0 != shownCurrent ?? $0 } ?? false
        guard updated.carSettings != existing.carSettings || currentDiffersFromShown else { return }
        try Self.validate(updated)
        enqueue(.quickEditCharge(id: id, current: current, target: target))
        if current != nil { noteLevelEdit(id) }
    }

    private func noteLevelEdit(_ id: String) {
        lastLevelEdit = LevelEdit(jobID: id, count: (lastLevelEdit?.count ?? 0) + 1)
    }

    public func moveProfiles(fromOffsets offsets: IndexSet, toOffset destination: Int) {
        guard !offsets.isEmpty, (0 ... profiles.count).contains(destination),
              offsets.allSatisfy({ profiles.indices.contains($0) }) else { return }
        let moving = profiles.enumerated().compactMap { offsets.contains($0.offset) ? $0.element : nil }
        var reordered = profiles.enumerated().compactMap { offsets.contains($0.offset) ? nil : $0.element }
        let adjustedDestination = destination - offsets.filter { $0 < destination }.count
        reordered.insert(contentsOf: moving, at: adjustedDestination)
        enqueue(.reorder(orderedIDs: reordered.map(\.id)))
    }

    /// Brings every car's saved charge in line with the charge source. A manual source has nothing to
    /// bring in, so this does nothing until a vehicle sync supplies its own values.
    public func syncChargesFromSource() {
        guard !chargeSource.isManual else { return }
        for car in profiles {
            guard let value = chargeSource.currentCharge(for: car), value.isFinite else { continue }
            let charge = min(100, max(0, value))
            guard car.applyingQuickEdit(current: charge, target: nil).carSettings != car.carSettings else { continue }
            enqueue(.quickEditCharge(id: car.id, current: charge, target: nil))
        }
    }

    /// Resolves once every queued write has been answered, so a caller that reads what the server holds can
    /// be sure its own edits are in it.
    public func waitUntilIdle() async {
        await drainTask?.value
    }

    // MARK: Queue

    @discardableResult
    private func enqueue(_ request: SiteJobRequest) -> Int {
        let id = state.enqueue(request)
        writeGeneration += 1
        publish()
        startDrainIfNeeded()
        return id
    }

    private func sendAwaited(_ request: SiteJobRequest) async throws -> SiteJobsResult {
        if isInvalidated { throw CancellationError() }
        return try await withCheckedThrowingContinuation { continuation in
            waiters[enqueue(request)] = continuation
        }
    }

    private func startDrainIfNeeded() {
        guard drainTask == nil, !isInvalidated else { return }
        drainTask = Task { await drain() }
    }

    /// Sends queued requests one at a time until none are left.
    private func drain() async {
        var needsRefetch = false
        while !isInvalidated, let operation = state.nextToSend() {
            do {
                let result = try await transport.send(operation.request, siteID: siteID)
                guard !isInvalidated else { break }
                state.succeeded(operation.id, jobs: result.jobs)
                writeGeneration += 1
                cache.save(result.jobs, siteID: siteID, at: now())
                lastSyncedAt = now()
                loadState = .loaded
                publish()
                waiters.removeValue(forKey: operation.id)?.resume(returning: result)
            } catch {
                guard !isInvalidated else { break }
                state.failed(operation.id)
                // No answer from the server means no connection: say the list is the saved copy, as a
                // failed fetch does. The next write or fetch that lands sets it back to `.loaded`.
                if Self.serverUnreachable(error), state.displayed != nil { loadState = .showingCached }
                publish()
                if let waiter = waiters.removeValue(forKey: operation.id) {
                    waiter.resume(throwing: error)
                } else if !(error is CancellationError) {
                    lastError = Self.message(for: error)
                }
                if Self.listChangedElsewhere(error, for: operation.request) { needsRefetch = true }
            }
        }
        drainTask = nil
        if needsRefetch, !isInvalidated { await refresh() }
    }

    /// True when the request got no answer from the server. The server's own answers, even errors,
    /// arrive as `PWUsageAPIError`; a cancelled request says nothing about the connection.
    private static func serverUnreachable(_ error: any Error) -> Bool {
        !(error is PWUsageAPIError) && !(error is CancellationError)
    }

    /// A 404 means the Job is gone; a refused reorder (400) means the list no longer matches ours.
    private static func listChangedElsewhere(_ error: any Error, for request: SiteJobRequest) -> Bool {
        guard case let .requestRejected(statusCode, _) = error as? PWUsageAPIError else { return false }
        if statusCode == 404 { return true }
        if statusCode == 400, case .reorder = request { return true }
        return false
    }

    /// Readable text for a failed write: the server's own reason when it gave one, else the generic line.
    public static func message(for error: any Error) -> String {
        if case let .requestRejected(_, message?) = error as? PWUsageAPIError { return message }
        if let apiError = error as? PWUsageAPIError, case .signInRequired = apiError {
            return apiError.errorDescription ?? saveFailureMessage
        }
        return saveFailureMessage
    }

    private func publish() {
        let shown = state.displayed
        let nextProfiles = shown?.profiles ?? []
        if profiles != nextProfiles { profiles = nextProfiles }
        // The saved pick stays while its Job is missing, so it applies again if the Job comes back.
        let pick = picks.pick(siteID: siteID).flatMap { id in nextProfiles.first { $0.id == id }?.id }
        let nextSelectedID = pick ?? nextProfiles.first?.id
        if selectedProfileID != nextSelectedID { selectedProfileID = nextSelectedID }
    }

    // MARK: Validation

    private static func trimmedOrNil(_ value: String?) -> String? {
        guard let value else { return nil }
        let trimmed = JobGlyphs.trimmedWhitespace(value)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func validate(_ profile: LoadProfile) throws {
        if profile.size != nil && profile.kind != .custom { throw LoadProfileError.invalidProfile }
        guard profile.energyKwh.isFinite, profile.energyKwh > 0,
              profile.durationHours.isFinite, profile.durationHours > 0 else {
            throw LoadProfileError.invalidProfile
        }
        // UTF-16 units, because the server counts a JS string's length.
        let nameLength = JobGlyphs.trimmedWhitespace(profile.name).utf16.count
        guard nameLength > 0, nameLength <= LoadProfile.maximumNameLength else {
            throw LoadProfileError.invalidProfile
        }
        if profile.kind == .car {
            guard let settings = profile.carSettings,
                  settings.capacityKwh.isFinite, settings.capacityKwh > 0,
                  settings.capacityKwh <= LoadProfile.maximumCarCapacityKwh,
                  settings.initialStateOfCharge.isFinite, (0 ... 100).contains(settings.initialStateOfCharge),
                  settings.targetStateOfCharge.isFinite,
                  (settings.initialStateOfCharge ... 100).contains(settings.targetStateOfCharge) else {
                throw LoadProfileError.invalidProfile
            }
        } else if profile.carSettings != nil {
            throw LoadProfileError.invalidProfile
        }
    }
}

/// Where the first fetch of a site's Jobs stands, for the Smart Shift screen.
public enum JobsLoadState: Equatable, Sendable {
    /// No cache, first fetch running.
    case loading
    case loaded
    /// The fetch failed and the cached list is on screen.
    case showingCached
    /// The fetch failed and there is nothing to show.
    case failed
}
