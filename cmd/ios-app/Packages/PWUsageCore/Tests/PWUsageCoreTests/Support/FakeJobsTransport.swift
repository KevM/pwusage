import Foundation
@testable import PWUsageCore

/// A stand-in server for a site's Jobs. It applies each request with the same rules the optimistic
/// reducer uses, records what it was sent, and can fail or pause a send so a test can interleave taps
/// with a reply in flight.
actor FakeJobsTransport: SmartShiftJobsTransport {
    private(set) var jobs: [SiteJob]
    private(set) var sentRequests: [SiteJobRequest] = []
    private(set) var fetchCount = 0

    private var failures: [any Error] = []
    private var fetchError: (any Error)?
    private var holdsNextSend = false
    private var heldSend: CheckedContinuation<Void, Never>?
    private var holdsNextFetch = false
    private var heldFetch: CheckedContinuation<Void, Never>?

    init(jobs: [SiteJob] = []) {
        self.jobs = jobs
    }

    func setJobs(_ jobs: [SiteJob]) { self.jobs = jobs }

    /// Fails the next `count` sends with `error`, then goes back to succeeding.
    func failNextSends(_ count: Int = 1, with error: any Error) {
        failures = Array(repeating: error, count: count)
    }

    func failFetches(with error: (any Error)?) { fetchError = error }

    /// The next send records its request, then waits for `releaseHeldSend()` before it is answered.
    func holdNextSend() { holdsNextSend = true }

    func releaseHeldSend() {
        heldSend?.resume()
        heldSend = nil
    }

    /// The next fetch reads the list, then waits for `releaseHeldFetch()` before it answers, so its answer
    /// can be older than a write made meanwhile.
    func holdNextFetch() { holdsNextFetch = true }

    func releaseHeldFetch() {
        heldFetch?.resume()
        heldFetch = nil
    }

    /// Polls until `count` sends have arrived, so a test knows a held send is in flight.
    func waitForSends(_ count: Int) async {
        for _ in 0 ..< 2000 where sentRequests.count < count {
            try? await Task.sleep(for: .milliseconds(1))
        }
    }

    func waitForFetches(_ count: Int) async {
        for _ in 0 ..< 2000 where fetchCount < count {
            try? await Task.sleep(for: .milliseconds(1))
        }
    }

    func fetchJobs(siteID: String) async throws -> [SiteJob] {
        fetchCount += 1
        if let fetchError { throw fetchError }
        let snapshot = jobs
        if holdsNextFetch {
            holdsNextFetch = false
            await withCheckedContinuation { heldFetch = $0 }
        }
        return snapshot
    }

    func send(_ request: SiteJobRequest, siteID: String) async throws -> SiteJobsResult {
        sentRequests.append(request)
        if holdsNextSend {
            holdsNextSend = false
            await withCheckedContinuation { heldSend = $0 }
        }
        if !failures.isEmpty { throw failures.removeFirst() }
        let touched = apply(request)
        return SiteJobsResult(jobs: jobs, job: touched.flatMap { id in jobs.first { $0.id == id } })
    }

    /// Applies `request` to the stored list and returns the id of the Job it created or changed.
    private func apply(_ request: SiteJobRequest) -> String? {
        var snapshot = SiteJobsSnapshot(jobs: jobs)
        var touched = request.jobID
        switch request {
        case let .create(new):
            let profile = LoadProfile(
                id: UUID().uuidString, name: Self.trimmed(new.name) ?? "", kind: new.kind,
                energyKwh: new.energyKwh, durationHours: new.durationHours, carSettings: new.carSettings,
                size: new.size, actionVerb: Self.trimmed(new.actionVerb), symbol: Self.trimmed(new.symbol))
            snapshot.profiles.append(profile)
            touched = profile.id
        case let .duplicate(id):
            guard let index = snapshot.profiles.firstIndex(where: { $0.id == id }) else { return nil }
            var copy = snapshot.profiles[index]
            copy = LoadProfile(
                id: UUID().uuidString, name: "\(copy.name) copy", kind: copy.kind, energyKwh: copy.energyKwh,
                durationHours: copy.durationHours, carSettings: copy.carSettings, size: copy.size,
                actionVerb: copy.actionVerb, symbol: copy.symbol)
            snapshot.profiles.insert(copy, at: index + 1)
            touched = copy.id
        default:
            snapshot = snapshot.applying(request)
        }
        jobs = snapshot.profiles.enumerated().map { index, profile in
            SiteJob(
                id: profile.id, name: profile.name, kind: profile.kind, energyKwh: profile.energyKwh,
                durationHours: profile.durationHours, carSettings: profile.carSettings, size: profile.size,
                actionVerb: profile.actionVerb, symbol: profile.symbol, sortOrder: index,
                isSelected: profile.id == snapshot.selectedProfileID,
                isLastEv: profile.id == snapshot.lastEVProfileID)
        }
        return touched
    }

    private static func trimmed(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }
}
