import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// A sleep the test releases one tick at a time; each tick moves the clock by the slept interval.
@MainActor
final class ProgressTicker {
    let clock: SolarTestClock
    private(set) var sleeps: [TimeInterval] = []
    private var released = 0
    private var waiters: [CheckedContinuation<Void, any Error>] = []

    init(clock: SolarTestClock) { self.clock = clock }

    func tick() {
        if let next = waiters.first {
            waiters.removeFirst()
            next.resume()
        } else {
            released += 1
        }
    }

    func sleep(_ interval: TimeInterval) async throws {
        sleeps.append(interval)
        if released > 0 {
            released -= 1
        } else {
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { continuation in
                    waiters.append(continuation)
                }
            } onCancel: {
                Task { @MainActor in self.cancelAll() }
            }
        }
        clock.advance(interval)
    }

    private func cancelAll() {
        let pending = waiters
        waiters.removeAll()
        for waiter in pending { waiter.resume(throwing: CancellationError()) }
    }
}

@MainActor
@Suite("Solar setup progress")
struct SolarSetupProgressModelTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "acct", siteID: "3f2b8c1e-5a47-4d0e-9b6a-1c2d3e4f5a6b")
    private let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("solar-progress-\(UUID().uuidString)", isDirectory: true)
    private let clock = SolarTestClock(Date(timeIntervalSince1970: 1_800_000_000))

    private func make(_ api: FakeSolarSetupAPI) -> (SolarSetupProgressModel, ProgressTicker) {
        let clock = clock
        let records = ServerSolarLayoutRecords(
            api: api, cache: ServerSolarSystemCache(directory: directory),
            environment: .init(
                activeAccountScopeID: { "acct" },
                calendar: Calendar(identifier: .gregorian), now: { clock.now }))
        let ticker = ProgressTicker(clock: clock)
        let model = SolarSetupProgressModel(
            records: records, api: api, now: { clock.now }, sleep: { try await ticker.sleep($0) })
        return (model, ticker)
    }

    /// An active onboarding with nothing found yet, in `phase`.
    private func loading(phase: String = "loading", nextAttemptAt: Date? = nil) throws -> SolarSystemFetch {
        try ServerProgressFixture.fetch { root in
            ServerProgressFixture.dropLayout(&root)
            ServerProgressFixture.set(&root, "presentation", "phase", phase)
            ServerProgressFixture.set(
                &root, "onboarding", "nextAttemptAt",
                nextAttemptAt.map(ServerProgressFixture.timestamp) ?? NSNull())
        }
    }

    /// Activates, waits for the first read, then watches until the loop sleeps.
    private func watch(_ model: SolarSetupProgressModel, _ ticker: ProgressTicker, api: FakeSolarSetupAPI)
        async throws {
        model.activate(scope: scope)
        try await eventually { model.status != nil }
        #expect(await api.count("fetch") == 1)
        model.setWatching(true)
        try await eventually { ticker.sleeps.count == 1 }
    }

    /// Releases one tick and waits until the loop sleeps again.
    private func tick(_ ticker: ProgressTicker) async throws {
        let sleeps = ticker.sleeps.count
        ticker.tick()
        try await eventually { ticker.sleeps.count == sleeps + 1 }
    }

    @Test func refreshesEvery30sWhileWatchingActive() async throws {
        let api = FakeSolarSetupAPI(next: try loading(phase: "foundImproving"))
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        for expected in 2 ... 4 {
            try await tick(ticker)
            #expect(await api.count("fetch") == expected)
        }
        #expect(ticker.sleeps.allSatisfy { $0 == 30 })
        #expect(await api.lastEtag == "\"v1\"")
        model.stop()
    }

    @Test func aFailedFirstReadWithNothingCachedKeepsTryingWhileWatched() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        await api.setFailsFetch(true)
        let (model, ticker) = make(api)
        model.activate(scope: scope)
        model.setWatching(true)
        try await eventually { ticker.sleeps.count == 1 }
        #expect(model.status == nil)
        await api.setFailsFetch(false)
        ticker.tick()
        try await eventually { model.status != nil }
        model.stop()
    }

    @Test func noLoopWhenNotWatching() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, ticker) = make(api)
        model.activate(scope: scope)
        try await eventually { model.status != nil }
        try await staysTrue { ticker.sleeps.isEmpty }
        #expect(await api.count("fetch") == 1)
        #expect(await api.count("nudge") == 0)
        // A fresh copy is not read again within five minutes.
        model.activate(scope: scope)
        try await staysTrue { ticker.sleeps.isEmpty }
        #expect(await api.count("fetch") == 1)
        model.stop()
    }

    @Test func stoppingWatchingEndsTheLoop() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        model.setWatching(false)
        ticker.tick()
        try await staysTrue { ticker.sleeps.count == 1 }
        #expect(await api.count("fetch") == 1)
        model.stop()
    }

    @Test func nudgesAtMostOncePerMinute() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 30 s
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 60 s
        #expect(await api.count("nudge") == 2)
        try await tick(ticker) // 90 s
        #expect(await api.count("nudge") == 2)
        model.stop()
    }

    @Test func rateLimitedNudgeWaitsRetryAfter() async throws {
        let api = FakeSolarSetupAPI(next: try loading(phase: "waiting"))
        await api.setNudgeAnswers([.rateLimited(retryAfter: 120)])
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        #expect(await api.count("nudge") == 1)
        for _ in 1 ... 3 { try await tick(ticker) } // 30, 60, 90 s
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 120 s
        #expect(await api.count("nudge") == 2)
        model.stop()
    }

    @Test func noNudgeBeforeTheServersNextAttempt() async throws {
        let api = FakeSolarSetupAPI(next: try loading(nextAttemptAt: clock.now.addingTimeInterval(45)))
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        try await tick(ticker) // 30 s
        #expect(await api.count("nudge") == 0)
        try await tick(ticker) // 60 s: the attempt time has passed
        #expect(await api.count("nudge") == 1)
        model.stop()
    }

    @Test func keepsReadingWhileStartingSoonWithNoOnboardingRowYet() async throws {
        let startingSoon = try ServerProgressFixture.fetch { root in
            ServerProgressFixture.dropLayout(&root)
            ServerProgressFixture.set(&root, "presentation", "phase", "waiting")
            ServerProgressFixture.set(&root, "presentation", "isOnboardingActive", false)
        }
        let api = FakeSolarSetupAPI(next: startingSoon)
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 30 s: read again, inside the nudge floor
        #expect(await api.count("fetch") == 2)
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 60 s: nudged again
        #expect(await api.count("nudge") == 2)
        model.stop()
    }

    @Test func noNudgeWhenFound() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        for _ in 1 ... 3 { try await tick(ticker) }
        #expect(await api.count("nudge") == 0)
        model.stop()
    }

    @Test func acknowledgesRevealOnce() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        #expect(model.status?.isRevealOwed == true)

        // Another member used the reveal up while this one plays: it keeps playing here.
        await api.setNext(try ServerProgressFixture.fetch(etag: "\"v2\"") { root in
            ServerProgressFixture.set(&root, "presentation", "revealOwed", false)
        })
        try await tick(ticker)
        #expect(await api.count("fetch") == 2)
        #expect(model.status?.isRevealOwed == true)
        #expect(await api.acknowledgements == 0)

        model.acknowledgeReveal()
        model.acknowledgeReveal()
        #expect(model.status?.isRevealOwed == false)
        try await eventuallyAsync { await api.acknowledgements == 1 }
        try await tick(ticker)
        #expect(await api.acknowledgements == 1)
        #expect(model.status?.isRevealOwed == false)
        model.stop()
    }

    @Test func aFailedRevealAcknowledgementIsRetriedOnTheNextRead() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        await api.setFailsAcknowledgement(true)

        model.acknowledgeReveal()
        try await eventuallyAsync { await api.acknowledgements == 1 }
        await api.setFailsAcknowledgement(false)
        try await tick(ticker) // the next read carries the acknowledgement again
        #expect(await api.acknowledgements == 2)
        try await tick(ticker)
        #expect(await api.acknowledgements == 2)
        model.stop()
    }

    @Test func aReadNotWatchedDropsARevealTheServerNoLongerOwes() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let (model, _) = make(api)
        model.activate(scope: scope)
        try await eventually { model.status?.isRevealOwed == true }
        await api.setNext(try ServerProgressFixture.fetch(etag: "\"v2\"") { root in
            ServerProgressFixture.set(&root, "presentation", "revealOwed", false)
        })
        clock.advance(SolarSetupProgressModel.readMaxAge)
        model.activate(scope: scope)
        try await eventually { model.status?.isRevealOwed == false }
        #expect(await api.acknowledgements == 0)
        model.stop()
    }

    #if DEBUG
        @Test func replayRevealIsLocal() async throws {
            let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch { root in
                ServerProgressFixture.set(&root, "presentation", "revealOwed", false)
            })
            let (model, _) = make(api)
            model.activate(scope: scope)
            try await eventually { model.status != nil }
            #expect(model.status?.isRevealOwed == false)
            model.replayReveal()
            #expect(model.status?.isRevealOwed == true)
            model.acknowledgeReveal()
            #expect(model.status?.isRevealOwed == false)
            try await staysTrue { model.status?.isRevealOwed == false }
            #expect(await api.calls == ["fetch"])
            #expect(await api.acknowledgements == 0)
            model.stop()
        }
    #endif

    @Test func restartCallsServer() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, _) = make(api)
        model.activate(scope: scope)
        try await eventually { model.status != nil }
        model.restart()
        try await eventuallyAsync { await api.count("restart") == 1 }
        model.stop()
    }

    @Test func stoppingClearsTheStatusAndASiteChangeDropsTheOldOne() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, _) = make(api)
        model.activate(scope: scope)
        try await eventually { model.status?.scope == scope }
        let other = SolarForecastSiteScope(accountScopeID: "acct", siteID: "other")
        model.activate(scope: other)
        #expect(model.status == nil)
        try await eventually { model.status?.scope == other }
        model.stop()
        #expect(model.status == nil)
    }
}
