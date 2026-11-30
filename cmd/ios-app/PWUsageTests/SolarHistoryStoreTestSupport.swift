import BackgroundTasks
import Foundation
import os
@testable import PWUsage
import PWUsageCore

actor HistoryAPI: SiteDaysAPI {
    struct Request: Sendable { let from: String; let changedSince: Date? }
    private var responses: [SiteDaysResponse]
    private let failAt: Int?
    private let failure: any Error
    private let onRequest: (@Sendable (Int) -> Void)?
    private(set) var requests: [Request] = []

    init(
        responses: [SiteDaysResponse],
        failAt: Int? = nil,
        failure: any Error = HistoryFailure.injected,
        onRequest: (@Sendable (Int) -> Void)? = nil
    ) {
        self.responses = responses
        self.failAt = failAt
        self.failure = failure
        self.onRequest = onRequest
    }

    func fetchSiteDays(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> SiteDaysResponse {
        requests.append(Request(from: from, changedSince: changedSince))
        onRequest?(requests.count)
        if requests.count == failAt { throw failure }
        return responses.isEmpty ? SiteDaysResponse(timeZone: .gmt, days: [], nextFrom: nil) : responses.removeFirst()
    }
}

enum HistoryFailure: Error { case injected }

actor SuspendedHistoryAPI: SiteDaysAPI {
    private var responseContinuation: CheckedContinuation<SiteDaysResponse, Never>?
    private var requestContinuation: CheckedContinuation<Void, Never>?
    private var requested = false

    func fetchSiteDays(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> SiteDaysResponse {
        requested = true
        requestContinuation?.resume()
        requestContinuation = nil
        return await withCheckedContinuation { responseContinuation = $0 }
    }

    func waitUntilRequested() async {
        guard !requested else { return }
        await withCheckedContinuation { requestContinuation = $0 }
    }

    func resume(with response: SiteDaysResponse) {
        responseContinuation?.resume(returning: response)
        responseContinuation = nil
    }
}

final class FakeBackgroundTask: CompletableBackgroundTask, @unchecked Sendable {
    private let completionLock = OSAllocatedUnfairLock(initialState: [Bool]())
    var completedCount: Int { completionLock.withLock { $0.count } }
    var lastSuccess: Bool? { completionLock.withLock { $0.last } }
    func setTaskCompleted(success: Bool) { completionLock.withLock { $0.append(success) } }
}
