import CloudKit
import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Engine-level rows of the lifecycle acceptance matrix: suspended startup, engine-only
/// restart, outgoing record reads, and concurrent start/stop requests.
/// See docs/plans/2026-11-01-solar-cloud-lifecycle-spec.md.
@MainActor
@Suite("Solar cloud engine lifecycle")
struct SolarCloudEngineLifecycleTests {
    private let account = "account-a"
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")

    /// Engine attachment itself is synchronous within the actor turn, so the binding
    /// boundary is the record store bind performed by activation.
    enum Boundary: CaseIterable, Sendable { case storeBinding, accountLookup, fetch }

    @Test(
        "Startup suspended at a boundary cannot publish after sign-out",
        arguments: Boundary.allCases, [true, false]
    )
    func suspendedStartupAfterSignOut(at boundary: Boundary, signsOut: Bool) async throws {
        let gate = LifecycleGate()
        let transport = FakeSolarCloudTransport(
            lookupGate: boundary == .accountLookup ? gate : nil,
            fetchGate: boundary == .fetch ? gate : nil
        )
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        if boundary == .storeBinding {
            await harness.records.setOnBindingChange { await gate.pass() }
        } else {
            #expect(await harness.sync.activate(session) == .active)
        }
        let starting = Task { await harness.sync.start(session: session) }
        try await eventually { gate.isHolding }
        let pausedToken = await harness.sync.currentEngineToken

        if signsOut {
            session.revoke()
            try await harness.sessionCleanup().signOut()
        }
        gate.release()
        await starting.value
        let token: SolarCloudEngineToken
        if signsOut {
            // The paused attempt's token; a pause before any attempt existed has none to replay.
            token = pausedToken ?? SolarCloudEngineToken()
        } else {
            token = try #require(await harness.sync.currentEngineToken)
        }
        await harness.sync.applyFetchedRecords([lifecycleCloudRecord(scope)], token: token)

        if signsOut {
            #expect(await harness.sync.isStarted == false)
            #expect(await harness.records.hasEngine == false)
            #expect(try await harness.freshRecord(scope) == nil)
            #expect(!FileManager.default.fileExists(atPath: harness.recordsFolder.path))
            if boundary == .fetch {
                let engine = try #require(transport.engines.first)
                try await eventually { engine.counts.cancels == 1 }
            } else {
                #expect(transport.engines.isEmpty)
            }
            #expect(transport.lookups == (boundary == .storeBinding ? 0 : 1))
        } else {
            #expect(await harness.sync.isStarted)
            #expect(await harness.records.hasEngine)
            if let pausedToken { #expect(pausedToken == token) }
            #expect(try await harness.freshRecord(scope)?.location == .lifecycleHome)
        }
    }

    @Test("An obsolete startup resumed after a stop and replacement start leaves only the replacement attached")
    func resumedObsoleteStartupKeepsReplacementBinding() async throws {
        let gate = LifecycleGate()
        let transport = FakeSolarCloudTransport(lookupGate: gate)
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        #expect(await harness.sync.activate(session) == .active)
        let obsolete = Task { await harness.sync.start(session: session) }
        try await eventually { gate.isHolding }
        let oldToken = try #require(await harness.sync.currentEngineToken)

        await harness.sync.stopEngine()
        await harness.sync.start(session: session)
        let newToken = try #require(await harness.sync.currentEngineToken)
        gate.release()
        await obsolete.value

        #expect(newToken != oldToken)
        #expect(await harness.sync.currentEngineToken == newToken)
        #expect(await harness.sync.isStarted)
        #expect(await harness.records.hasEngine)
        #expect(transport.engines.count == 1)
        await #expect(throws: CancellationError.self) {
            try await harness.records.applyRemoteRecord(
                .lifecycleRemote, scope: scope, from: harness.sync, engine: oldToken
            )
        }
        _ = try await harness.records.applyRemoteRecord(
            .lifecycleRemote, scope: scope, from: harness.sync, engine: newToken
        )
        #expect(try await harness.freshRecord(scope)?.location == .lifecycleHome)
    }

    @Test("Concurrent starts and stops coalesce without orphaned attachments", arguments: [false, true])
    func concurrentStartsAndStopsCoalesce(signsOut: Bool) async throws {
        let transport = FakeSolarCloudTransport()
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        let sync = harness.sync
        await withTaskGroup(of: Void.self) { group in
            for index in 0 ..< 40 {
                group.addTask {
                    if index.isMultiple(of: 3) {
                        await sync.stopEngine()
                    } else {
                        await sync.start(session: session)
                    }
                }
            }
        }
        await sync.start(session: session)
        if signsOut {
            session.revoke()
            try await harness.sessionCleanup().signOut()
        }

        let engines = transport.engines
        #expect(!engines.isEmpty)
        #expect(engines.count <= 27)
        if signsOut {
            #expect(await sync.isStarted == false)
            #expect(await harness.records.hasEngine == false)
            try await eventually { engines.allSatisfy { $0.counts.cancels == 1 } }
        } else {
            let token = try #require(await sync.currentEngineToken)
            #expect(await sync.isStarted)
            #expect(await harness.records.hasEngine)
            _ = try await harness.records.applyRemoteRecord(.lifecycleRemote, scope: scope, from: sync, engine: token)
            try await eventually { engines.dropLast().allSatisfy { $0.counts.cancels == 1 } }
            #expect(engines.last?.counts.cancels == 0)
        }
    }

    @Test("A running engine keeps its delegate alive, since CKSyncEngine holds it weakly")
    func runningEngineRetainsDelegate() async throws {
        let transport = FakeSolarCloudTransport()
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        await harness.sync.start(session: session)

        let engine = try #require(transport.engines.first)
        #expect(await harness.sync.isStarted)
        #expect(engine.delegate != nil)
    }

    @Test("Fetching after an iCloud sign-in leaves the delegate callback, and nothing is sent")
    func engineCallsLeaveTheDelegateCallback() async throws {
        let transport = FakeSolarCloudTransport()
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        await harness.sync.start(session: session)
        let engine = try #require(transport.engines.first)
        let token = try #require(await harness.sync.currentEngineToken)

        await FakeEngineCallback.$isActive.withValue(true) {
            await harness.sync.handleAccountChange(.signIn(currentUser: CKRecord.ID(recordName: "user")), token: token)
            await harness.sync.recordChanged(scope, session: session)
        }

        try await eventually { engine.counts.fetches == 2 }
        #expect(engine.counts.callbackViolations == 0)
    }

    @Test("The initial fetch wait returns at once without a transport")
    func initialFetchWaitWithoutTransport() async throws {
        let harness = try SolarCloudLifecycleHarness()
        defer { harness.removeFiles() }
        await harness.sync.awaitInitialFetch()
    }

    @Test("The initial fetch wait ends when the fetch finishes, and returns at once afterwards")
    func initialFetchWaitEndsWithTheFetch() async throws {
        let gate = LifecycleGate()
        let transport = FakeSolarCloudTransport(fetchGate: gate)
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        let starting = Task { await harness.sync.start(session: session) }
        try await eventually { gate.isHolding }
        let probe = CompletionProbe()
        let waiting = Task {
            await harness.sync.awaitInitialFetch()
            probe.complete()
        }
        try await staysTrue { !probe.isComplete }

        gate.release()
        await waiting.value
        await starting.value

        await harness.sync.awaitInitialFetch()
    }

    @Test("The initial fetch wait ends when the account has no iCloud")
    func initialFetchWaitEndsWithoutAccount() async throws {
        let transport = FakeSolarCloudTransport()
        transport.setStatus(.noAccount)
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        let waiting = Task { await harness.sync.awaitInitialFetch() }
        await harness.sync.start(session: session)
        await waiting.value
    }

    @Test("A fetch that never completes cannot hold the wait past its bound")
    func initialFetchWaitIsBounded() async throws {
        let gate = LifecycleGate()
        let transport = FakeSolarCloudTransport(fetchGate: gate)
        let harness = try SolarCloudLifecycleHarness(
            transport: transport.transport, initialFetchTimeout: .milliseconds(50)
        )
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        let starting = Task { await harness.sync.start(session: session) }
        try await eventually { gate.isHolding }

        await harness.sync.awaitInitialFetch()

        #expect(gate.isHolding)
        gate.release()
        await starting.value
    }

    @Test("Unavailable iCloud leaves the session offline, and a later start attaches an engine")
    func unavailableCloudStaysOffline() async throws {
        let transport = FakeSolarCloudTransport()
        transport.setStatus(.noAccount)
        let harness = try SolarCloudLifecycleHarness(transport: transport.transport)
        defer { harness.removeFiles() }
        let session = harness.sync.issueSession(accountScopeID: account)
        await harness.sync.start(session: session)
        try await harness.records.setLocation(.lifecycleHome, scope: scope)

        #expect(await harness.sync.isStarted == false)
        #expect(await harness.records.hasEngine == false)
        #expect(transport.lookups == 1)
        #expect(transport.engines.isEmpty)

        transport.setStatus(.available)
        await harness.sync.start(session: session)

        #expect(transport.engines.count == 1)
        #expect(await harness.sync.isStarted)
        #expect(await harness.records.isWritable)
    }
}
