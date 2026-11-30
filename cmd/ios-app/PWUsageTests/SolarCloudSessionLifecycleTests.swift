import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Session-level rows of the lifecycle acceptance matrix: activation and the sign-out cleanup
/// barrier. iCloud is read-only, so a local save notifies nothing.
/// See docs/plans/2026-11-01-solar-cloud-lifecycle-spec.md.
@MainActor
@Suite("Solar cloud session lifecycle")
struct SolarCloudSessionLifecycleTests {
    private let account = "account-a"

    private func scope(_ site: String, account: String = "account-a") -> SolarForecastSiteScope {
        SolarForecastSiteScope(accountScopeID: account, siteID: site)
    }

    @Test("Activating the current session again keeps its engine")
    func repeatedActivationIsIdempotent() async throws {
        let transport = FakeSolarCloudTransport()
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        await harness.sync.start(session: session)
        let token = await harness.sync.currentEngineToken

        #expect(await harness.sync.activate(session) == .active)
        await harness.sync.start(session: session)

        #expect(await harness.sync.currentEngineToken == token)
        #expect(transport.engines.count == 1)
        #expect(await harness.records.hasEngine)
    }

    @Test("A replacement cannot write until the old session's cleanup barrier resolves", arguments: [true, false])
    func replacementWaitsForCleanupBarrier(sameAccount: Bool) async throws {
        let harness = try SolarCloudLifecycleHarness()
        defer { harness.removeFiles() }
        let old = harness.sync.issueSession(accountScopeID: account)
        #expect(await harness.sync.activate(old) == .active)
        let oldScope = scope("site-old")
        try await harness.records.setLocation(.lifecycleHome, scope: oldScope)
        let gate = LifecycleGate()
        let records = harness.records
        let ending = Task {
            try await harness.sync.endSession {
                await gate.pass()
                try await records.removeAll()
            }
        }
        try await eventually { gate.isHolding }

        let nextAccount = sameAccount ? account : "account-b"
        let next = harness.sync.issueSession(accountScopeID: nextAccount)
        let probe = CompletionProbe()
        let activation = Task {
            let result = await harness.sync.activate(next)
            probe.complete()
            return result
        }
        let nextScope = scope("site-new", account: nextAccount)
        await #expect(throws: CancellationError.self) {
            try await records.setLocation(.lifecycleOther, scope: nextScope)
        }
        try await staysTrue { !probe.isComplete }

        gate.release()
        try await ending.value
        #expect(await activation.value == .active)
        try await records.setLocation(.lifecycleOther, scope: nextScope)
        #expect(try await harness.freshRecord(oldScope) == nil)
        #expect(try await harness.freshRecord(nextScope)?.location == .lifecycleOther)
    }

    @Test("A failed cleanup step still runs the rest, blocks replacement writes, and can be retried")
    func failedCleanupBlocksReplacementUntilRetried() async throws {
        let harness = try SolarCloudLifecycleHarness()
        defer { harness.removeFiles() }
        let old = harness.sync.issueSession(accountScopeID: account)
        #expect(await harness.sync.activate(old) == .active)
        let oldScope = scope("site-old")
        try await harness.records.setLocation(.lifecycleHome, scope: oldScope)
        final class CleanupGate: @unchecked Sendable { var shouldFail = true }
        let gateState = CleanupGate()
        var cleanup = harness.sessionCleanup()
        cleanup.additionalCleanup = {
            if gateState.shouldFail { throw LifecycleCleanupFailure() }
        }
        let gate = LifecycleGate()
        await harness.records.setOnBindingChange { await gate.pass() }
        old.revoke()
        let ending = Task { try await cleanup.signOut() }
        try await eventually { gate.isHolding }
        let next = harness.sync.issueSession(accountScopeID: account)
        let activation = Task { await harness.sync.activate(next) }

        gate.release()

        await #expect(throws: LifecycleCleanupFailure.self) { try await ending.value }
        #expect(await activation.value == .cleanupRequired)
        #expect(try await harness.freshRecord(oldScope) == nil)
        #expect(await harness.records.isWritable == false)
        await #expect(throws: CancellationError.self) {
            try await harness.records.setLocation(.lifecycleOther, scope: scope("site-new"))
        }

        gateState.shouldFail = false
        try await cleanup.signOut()
        let retried = harness.sync.issueSession(accountScopeID: account)
        #expect(next.isValid == false)
        #expect(await harness.sync.activate(retried) == .active)
        try await harness.records.setLocation(.lifecycleOther, scope: scope("site-new"))
        #expect(try await harness.freshRecord(scope("site-new"))?.location == .lifecycleOther)
    }

    @Test("A concurrent activation of the same session returns only after the store is bound")
    func joinedActivationWaitsForBinding() async throws {
        let harness = try SolarCloudLifecycleHarness()
        defer { harness.removeFiles() }
        try await harness.sessionCleanup().signOut()
        #expect(await harness.records.isWritable == false)
        let gate = LifecycleGate()
        await harness.records.setOnBindingChange { await gate.pass() }
        let session = harness.sync.issueSession(accountScopeID: account)
        let first = Task { await harness.sync.activate(session) }
        try await eventually { gate.isHolding }
        let probe = CompletionProbe()
        let joined = Task {
            let result = await harness.sync.activate(session)
            probe.complete()
            return result
        }
        try await staysTrue { !probe.isComplete }

        gate.release()

        #expect(await joined.value == .active)
        #expect(await first.value == .active)
        #expect(await harness.records.isWritable)
    }

    @Test("Concurrent sign-outs join one cleanup barrier")
    func repeatedEndJoinsOneBarrier() async throws {
        let harness = try SolarCloudLifecycleHarness()
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        #expect(await harness.sync.activate(session) == .active)
        let gate = LifecycleGate()
        let probe = CleanupCounter()
        let cleanup: @MainActor @Sendable () async throws -> Void = {
            probe.count += 1
            await gate.pass()
        }
        let first = Task { try await harness.sync.endSession(cleanup: cleanup) }
        try await eventually { gate.isHolding }
        let second = Task { try await harness.sync.endSession(cleanup: cleanup) }
        try await staysTrue { probe.count == 1 }

        gate.release()
        try await first.value
        try await second.value

        #expect(probe.count == 1)
        #expect(session.isValid == false)
    }
}

private actor NoopSync: SolarLayoutSyncing {
    func recordChanged(_ scope: SolarForecastSiteScope, session: SolarCloudSession) {}
}

@MainActor
private final class CleanupCounter {
    var count = 0
}
