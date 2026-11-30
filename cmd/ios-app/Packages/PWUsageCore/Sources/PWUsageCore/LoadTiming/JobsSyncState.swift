/// One request waiting for, or being sent to, the server.
public struct PendingJobOperation: Equatable, Sendable {
    public let id: Int
    public var request: SiteJobRequest
    public var isInFlight: Bool
}

/// The optimistic-sync rules for a site's Jobs. The server's last answer is `confirmed`; requests the
/// person has made since are `pending`, sent one at a time. `displayed` is `confirmed` with every pending
/// request applied in order, so a late reply never overwrites newer taps and a failure rolls back.
public struct JobsSyncState: Equatable, Sendable {
    public private(set) var confirmed: SiteJobsSnapshot?
    public private(set) var pending: [PendingJobOperation] = []
    private var nextID = 0

    public var displayed: SiteJobsSnapshot? {
        confirmed.map { snapshot in pending.reduce(snapshot) { $0.applying($1.request) } }
    }

    public init(confirmed: SiteJobsSnapshot? = nil) {
        self.confirmed = confirmed
    }

    /// Queues a request and returns its operation id. A quick edit that follows an unsent quick edit of the
    /// same Job, with nothing in between, replaces it, so rapid taps send one request. That returns the
    /// replaced operation's id.
    @discardableResult
    public mutating func enqueue(_ request: SiteJobRequest) -> Int {
        if case let .quickEditCharge(id, current, target) = request,
           let last = pending.last, !last.isInFlight,
           case let .quickEditCharge(lastID, lastCurrent, lastTarget) = last.request, lastID == id {
            pending[pending.count - 1].request = .quickEditCharge(
                id: id, current: current ?? lastCurrent,
                target: target ?? liftedTarget(by: last) ?? lastTarget)
            return last.id
        }
        let operation = PendingJobOperation(id: nextID, request: request, isInFlight: false)
        nextID += 1
        pending.append(operation)
        return operation.id
    }

    /// The target an unsent quick edit moved on screen (raising the current charge past it lifts it), or nil
    /// when it left the target alone. A collapsed request carries it, so a later, lower current charge
    /// can't drop the target back to what the server still has.
    private func liftedTarget(by operation: PendingJobOperation) -> Double? {
        guard let index = pending.firstIndex(where: { $0.id == operation.id }), let confirmed,
              case let .quickEditCharge(id, _, _) = operation.request else { return nil }
        let before = pending[..<index].reduce(confirmed) { $0.applying($1.request) }
        let after = before.applying(operation.request)
        func target(_ snapshot: SiteJobsSnapshot) -> Double? {
            snapshot.profiles.first { $0.id == id }?.carSettings?.targetStateOfCharge
        }
        guard let lifted = target(after), lifted != target(before) else { return nil }
        return lifted
    }

    /// The next request to send, marked in flight. Nil while one is already in flight or none wait.
    public mutating func nextToSend() -> PendingJobOperation? {
        guard !pending.contains(where: \.isInFlight), !pending.isEmpty else { return nil }
        pending[0].isInFlight = true
        return pending[0]
    }

    /// The server accepted the request: its answer becomes the confirmed list. A reply for a request
    /// that is no longer pending is ignored.
    public mutating func succeeded(_ id: Int, jobs: [SiteJob]) {
        guard pending.contains(where: { $0.id == id }) else { return }
        pending.removeAll { $0.id == id }
        confirmed = SiteJobsSnapshot(jobs: jobs)
    }

    /// The request failed: it and every later request for the same Job are dropped, which rolls them back.
    public mutating func failed(_ id: Int) {
        guard let failed = pending.first(where: { $0.id == id }) else { return }
        let jobID = failed.request.jobID
        pending.removeAll { operation in
            operation.id == id || (jobID != nil && operation.request.jobID == jobID && operation.id > id)
        }
    }

    /// Takes a fresh server list. Ignored while requests are pending, since it may predate them.
    @discardableResult
    public mutating func fetched(_ jobs: [SiteJob]) -> Bool {
        guard pending.isEmpty else { return false }
        confirmed = SiteJobsSnapshot(jobs: jobs)
        return true
    }
}
