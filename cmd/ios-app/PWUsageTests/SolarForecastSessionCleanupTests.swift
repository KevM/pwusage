import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Solar session cleanup")
struct SolarForecastSessionCleanupTests {
    @Test("Overlapping callers share the account cleanup")
    @MainActor
    func overlappingCleanup() async throws {
        let gate = CleanupGate()
        let cleanup = SolarSessionCleanup()
        cleanup.additionalCleanup = { await gate.run() }
        let first = Task { try? await cleanup.signOut() }
        defer { gate.release() }
        try await eventually { gate.runs == 1 }
        let second = Task {
            gate.secondCallerStarted = true
            return try? await cleanup.signOut()
        }
        try await eventually { gate.secondCallerStarted }
        gate.release()

        #expect(await first.value != nil)
        #expect(await second.value != nil)
        #expect(gate.runs == 1)
    }

    @Test("Session cleanup clears service history")
    @MainActor
    func sessionCleanup() async throws {
        let clock = MutableSolarClock(SolarProviderFixture.date("2026-10-18 09:00:00"))
        let automatic = OpenMeteoHarness(
            clock: clock,
            body: SolarProviderFixture.openMeteoBody(now: clock.now())
        )
        let service = SolarForecastService(
            providers: [automatic.provider],
            history: SolarForecastHistory(file: InMemorySolarFile(), clock: clock),
            clock: clock
        )
        await service.activateAccountScope(SolarProviderFixture.scopeA.accountScopeID)
        _ = try #require(await service.publication(for: SolarProviderFixture.request(now: clock.now())))
        let cleanup = SolarSessionCleanup(service: service)
        try await cleanup.signOut()
        #expect(await automatic.provider.cachedForecast(for: SolarProviderFixture.request(now: clock.now())) == nil)
        let refused = await automatic.provider.refresh(SolarProviderFixture.request(now: clock.now(), manual: true))
        #expect(refused.outcome == .refreshed, "Cleanup keeps the device ledger, which still has room")
        #expect(await automatic.transport.requests.count == 2)
    }
}

@MainActor
private final class CleanupGate {
    var secondCallerStarted = false
    private(set) var runs = 0
    private var continuation: CheckedContinuation<Void, Never>?

    func run() async {
        runs += 1
        guard runs == 1 else { return }
        await withCheckedContinuation { continuation = $0 }
    }

    func release() {
        continuation?.resume()
        continuation = nil
    }
}
