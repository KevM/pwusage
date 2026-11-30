import BackgroundTasks
import Foundation
import os
@testable import PWUsage
import PWUsageCore

actor HistoryAPI: MobileSolarHistoryDataAPI {
    struct Request: Sendable { let from: String; let changedSince: Date? }
    private var responses: [MobileSolarHistoryResponse]
    private let failAt: Int?
    private let failure: any Error
    private let onRequest: (@Sendable (Int) -> Void)?
    private(set) var requests: [Request] = []

    init(
        responses: [MobileSolarHistoryResponse],
        failAt: Int? = nil,
        failure: any Error = HistoryFailure.injected,
        onRequest: (@Sendable (Int) -> Void)? = nil
    ) {
        self.responses = responses
        self.failAt = failAt
        self.failure = failure
        self.onRequest = onRequest
    }

    func fetchSolarHistory(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> MobileSolarHistoryResponse {
        requests.append(Request(from: from, changedSince: changedSince))
        onRequest?(requests.count)
        if requests.count == failAt { throw failure }
        return responses.isEmpty ? .disabled : responses.removeFirst()
    }
}

enum HistoryFailure: Error { case injected }

actor SuspendedHistoryAPI: MobileSolarHistoryDataAPI {
    private var responseContinuation: CheckedContinuation<MobileSolarHistoryResponse, Never>?
    private var requestContinuation: CheckedContinuation<Void, Never>?
    private var requested = false

    func fetchSolarHistory(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> MobileSolarHistoryResponse {
        requested = true
        requestContinuation?.resume()
        requestContinuation = nil
        return await withCheckedContinuation { responseContinuation = $0 }
    }

    func waitUntilRequested() async {
        guard !requested else { return }
        await withCheckedContinuation { requestContinuation = $0 }
    }

    func resume(with response: MobileSolarHistoryResponse) {
        responseContinuation?.resume(returning: response)
        responseContinuation = nil
    }
}

actor ScopeSwitchingHistoryAPI: MobileSolarHistoryDataAPI {
    private let page: MobileSolarHistoryResponse
    private var requestContinuation: CheckedContinuation<Void, Never>?
    private var resumeContinuation: CheckedContinuation<MobileSolarHistoryResponse, Never>?
    private var requestCount = 0

    init(page: MobileSolarHistoryResponse) {
        self.page = page
    }

    func fetchSolarHistory(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> MobileSolarHistoryResponse {
        requestCount += 1
        if requestCount == 1 {
            requestContinuation?.resume()
            requestContinuation = nil
            return await withCheckedContinuation { resumeContinuation = $0 }
        }
        return page
    }

    func waitUntilRequested() async {
        guard requestCount == 0 else { return }
        await withCheckedContinuation { requestContinuation = $0 }
    }

    func resumeScopeA() {
        resumeContinuation?.resume(returning: page)
        resumeContinuation = nil
    }
}

final class FakeBackgroundTask: CompletableBackgroundTask, @unchecked Sendable {
    private let completionLock = OSAllocatedUnfairLock(initialState: [Bool]())
    var completedCount: Int { completionLock.withLock { $0.count } }
    var lastSuccess: Bool? { completionLock.withLock { $0.last } }
    func setTaskCompleted(success: Bool) { completionLock.withLock { $0.append(success) } }
}
