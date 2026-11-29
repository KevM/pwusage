import Foundation
@testable import PWUsageCore
import Testing

@Suite("Open-Meteo automatic provider")
struct OpenMeteoProviderTests {
    @Test func oneWeatherRequestForAllPlanesAndFreshCache() async throws {
        let now = SolarProviderFixture.date("2026-10-28 23:45:00")
        let start = SolarProviderFixture.date("2026-10-28 00:00:00", in: .gmt)
        let transport = OpenMeteoTestTransport(body: try OpenMeteoFixture.body(start: start, hours: 144))
        let clock = MutableSolarClock(now)
        let provider = OpenMeteoProvider(
            client: OpenMeteoClient(transport: transport),
            ledger: SolarForecastRequestLedger(file: InMemorySolarFile(), clock: clock),
            cache: SolarForecastAutomaticCache(file: InMemorySolarFile()), clock: clock)
        let layout = SolarProviderFixture.layout(planes: [
            SolarLayoutPlane(azimuth: 90, tilt: 20, dcKwp: 4),
            SolarLayoutPlane(azimuth: 270, tilt: 20, dcKwp: 4)])
        let request = SolarProviderFixture.request(now: now, layout: layout)
        let first = await provider.refresh(request)
        #expect(first.outcome == .refreshed)
        #expect(first.batch?.providerID == .openMeteo)
        #expect(await provider.refresh(request).outcome == .fresh)
        clock.advance(by: 1800)
        let afterMidnight = SolarProviderFixture.request(now: clock.now(), layout: layout)
        #expect(await provider.refresh(afterMidnight).outcome == .fresh)
        #expect(await transport.requests.count == 1)
    }

    @Test("A changed manual layout bypasses a fresh cache and reuses the new batch on the next automatic refresh")
    func manualLayoutRevision() async throws {
        let now = SolarProviderFixture.date("2026-10-28 09:00:00")
        let start = SolarProviderFixture.date("2026-10-27 00:00:00", in: .gmt)
        let body = try OpenMeteoFixture.body(start: start, hours: 144)
        let harness = OpenMeteoHarness(clock: MutableSolarClock(now), body: body)
        let record = SolarLayoutRecord(
            location: SolarProviderFixture.location, manualLayout: ManualSolarLayoutFixtures.layout()
        )
        guard case .enabled(let location?, let layout?, nil) = record.response(historyEnabled: true) else {
            Issue.record("Expected the saved manual layout to be forecastable without a detection")
            return
        }
        #expect(layout.isManual)
        #expect(layout.planes.count == 8)
        #expect(layout.planes[2].azimuth == 180)
        #expect(layout.planes[2].tilt == 20)
        #expect(layout.acClipKw == nil)
        let request = SolarProviderFixture.request(now: now, layout: layout, location: location)
        let first = await harness.provider.refresh(request)
        #expect(first.outcome == .refreshed)

        var saved = record
        saved.manualSetAt = now
        guard case .enabled(_, let updated?, nil) = saved.response(historyEnabled: true) else {
            Issue.record("Expected the edited manual layout to remain forecastable")
            return
        }
        let changed = SolarProviderFixture.request(now: now, layout: updated, location: location)
        #expect(await harness.provider.cachedForecast(for: changed) == nil)
        let second = await harness.provider.refresh(changed)
        #expect(second.outcome == .refreshed)
        #expect(first.batch?.fingerprint == second.batch?.fingerprint)
        #expect(first.batch?.cacheRevision != second.batch?.cacheRevision)
        #expect(await harness.provider.refresh(changed).outcome == .fresh)
        #expect(await harness.transport.requests.count == 2)
    }

    @Test func rateLimitDefersNextAttempt() async throws {
        let now = SolarProviderFixture.date("2026-10-28 09:00:00")
        let clock = MutableSolarClock(now)
        let transport = OpenMeteoTestTransport(body: Data(), status: 429, headers: ["Retry-After": "120"])
        let provider = OpenMeteoProvider(
            client: OpenMeteoClient(transport: transport, clock: clock),
            ledger: SolarForecastRequestLedger(file: InMemorySolarFile(), clock: clock),
            cache: SolarForecastAutomaticCache(file: InMemorySolarFile()), clock: clock)
        let request = SolarProviderFixture.request(now: now)
        let expected = SolarForecastRefreshOutcome.deferred(until: now.addingTimeInterval(120))
        #expect(await provider.refresh(request).outcome == expected)
        let manualRetry = SolarProviderFixture.request(now: now, manual: true)
        #expect(await provider.refresh(manualRetry).outcome == expected)
        #expect(await transport.requests.count == 1)
    }

    @Test func fingerprintIncludesUnroundedPlaneGeometry() async {
        let provider = OpenMeteoProvider()
        let now = SolarProviderFixture.date("2026-10-28 09:00:00")
        let first = SolarProviderFixture.request(now: now, layout: SolarProviderFixture.layout(planes: [
            SolarLayoutPlane(azimuth: 90.1, tilt: 20.1, dcKwp: 4)]))
        let second = SolarProviderFixture.request(now: now, layout: SolarProviderFixture.layout(planes: [
            SolarLayoutPlane(azimuth: 90.2, tilt: 20.2, dcKwp: 4)]))
        #expect(await provider.configuration(for: first).fingerprint != provider.configuration(for: second).fingerprint)
    }
    @Test("A late weather completion after account change cannot repopulate cache")
    func accountChangeFencesWeather() async throws {
        let now = SolarProviderFixture.date("2026-10-28 09:00:00")
        let start = SolarProviderFixture.date("2026-10-28 00:00:00", in: .gmt)
        let transport = HeldOpenMeteoTransport(body: try OpenMeteoFixture.body(start: start))
        let clock = MutableSolarClock(now)
        let provider = OpenMeteoProvider(
            client: OpenMeteoClient(transport: transport),
            ledger: SolarForecastRequestLedger(file: InMemorySolarFile(), clock: clock),
            cache: SolarForecastAutomaticCache(file: InMemorySolarFile()), clock: clock)
        await provider.activateAccountScope("account-a")
        let request = SolarProviderFixture.request(now: now)
        let fetch = Task { await provider.refresh(request) }
        await transport.waitUntilStarted()
        await provider.activateAccountScope("account-b")
        await transport.release()
        #expect(await fetch.value.outcome == .cancelled)
        #expect(await provider.cachedForecast(for: request) == nil)
    }

    @Test("Expiration cancellation cannot save an uncancellable late transport response")
    func cancelledResponseIsDiscarded() async throws {
        let now = SolarProviderFixture.date("2026-10-28 09:00:00")
        let start = SolarProviderFixture.date("2026-10-28 00:00:00", in: .gmt)
        let transport = HeldOpenMeteoTransport(body: try OpenMeteoFixture.body(start: start))
        let clock = MutableSolarClock(now)
        let provider = OpenMeteoProvider(
            client: OpenMeteoClient(transport: transport),
            ledger: SolarForecastRequestLedger(file: InMemorySolarFile(), clock: clock),
            cache: SolarForecastAutomaticCache(file: InMemorySolarFile()), clock: clock)
        let request = SolarProviderFixture.request(now: now)
        let fetch = Task { await provider.refresh(request) }
        await transport.waitUntilStarted()
        fetch.cancel()
        await transport.release()
        #expect(await fetch.value.outcome == .cancelled)
        #expect(await provider.cachedForecast(for: request) == nil)
    }
    @MainActor
    private func eventuallyAsync(_ predicate: @escaping @Sendable () async -> Bool) async throws {
        var matched = false
        let observer = Task { @MainActor in
            while !Task.isCancelled {
                if await predicate() { matched = true; return }
                await Task.yield()
            }
        }
        defer { observer.cancel() }
        try await eventually { matched }
    }

    @MainActor
    @Test("Cancelling one coalesced caller promptly detaches it while the other completes")
    func cancellingOneWaiterPreservesOthers() async throws {
        let now = SolarProviderFixture.date("2026-10-28 09:00:00")
        let start = SolarProviderFixture.date("2026-10-28 00:00:00", in: .gmt)
        let transport = HeldOpenMeteoTransport(body: try OpenMeteoFixture.body(start: start))
        let clock = MutableSolarClock(now)
        let ledgerFile = InMemorySolarFile<SolarForecastRequestLedgerState>()
        let provider = OpenMeteoProvider(
            client: OpenMeteoClient(transport: transport),
            ledger: SolarForecastRequestLedger(file: ledgerFile, clock: clock),
            cache: SolarForecastAutomaticCache(file: InMemorySolarFile()), clock: clock)
        let request = SolarProviderFixture.request(now: now)
        var cancelled: SolarForecastProviderResult?
        let first = Task { @MainActor in cancelled = await provider.refresh(request) }
        await transport.waitUntilStarted()
        let second = Task { await provider.refresh(request) }
        defer { first.cancel(); second.cancel() }
        try await eventuallyAsync { await provider.activeRefreshWaiterCount == 2 }
        first.cancel()
        do { try await eventually { cancelled != nil } } catch {
            await transport.release()
            await first.value
            _ = await second.value
            throw error
        }
        #expect(cancelled?.outcome == .cancelled)
        #expect(await transport.cancellations == 0)
        await transport.release()
        #expect(await second.value.outcome == .refreshed)
        #expect(await ledgerFile.value?.requests.count == 1, "A sent request remains charged exactly once")
        #expect(await provider.cachedForecast(for: request) != nil)
    }

    @MainActor
    @Test("The final waiter cancels transport and returns before an uncancellable response arrives")
    func finalWaiterReturnsPromptly() async throws {
        let now = SolarProviderFixture.date("2026-10-28 09:00:00")
        let start = SolarProviderFixture.date("2026-10-28 00:00:00", in: .gmt)
        let transport = HeldOpenMeteoTransport(body: try OpenMeteoFixture.body(start: start))
        let clock = MutableSolarClock(now)
        let provider = OpenMeteoProvider(
            client: OpenMeteoClient(transport: transport),
            ledger: SolarForecastRequestLedger(file: InMemorySolarFile(), clock: clock),
            cache: SolarForecastAutomaticCache(file: InMemorySolarFile()), clock: clock)
        let request = SolarProviderFixture.request(now: now)
        var result: SolarForecastProviderResult?
        let caller = Task { @MainActor in result = await provider.refresh(request) }
        await transport.waitUntilStarted()
        caller.cancel()
        do {
            try await eventually { result != nil }
            try await eventuallyAsync { await transport.cancellations == 1 }
        } catch {
            await transport.release()
            await caller.value
            throw error
        }
        #expect(result?.outcome == .cancelled)
        #expect(await provider.activeRefreshWaiterCount == 0)
        await transport.release()
        #expect(await provider.cachedForecast(for: request) == nil)
    }
    @Test("Elapsed intervals support projection but cannot become same-day forecast training")
    func retainedElapsedHoursDoNotTrainCorrection() async throws {
        let now = SolarProviderFixture.date("2026-10-28 09:04:00")
        let start = SolarProviderFixture.date("2026-10-27 00:00:00", in: .gmt)
        let transport = OpenMeteoTestTransport(body: try OpenMeteoFixture.body(start: start, hours: 144))
        let clock = MutableSolarClock(now)
        let provider = OpenMeteoProvider(
            client: OpenMeteoClient(transport: transport),
            ledger: SolarForecastRequestLedger(file: InMemorySolarFile(), clock: clock),
            cache: SolarForecastAutomaticCache(file: InMemorySolarFile()), clock: clock)
        let request = SolarProviderFixture.request(now: now)
        let result = await provider.refresh(request)
        let batch = try #require(result.batch)
        let dayStart = SolarProviderFixture.date("2026-10-28 00:00:00")
        #expect(batch.coverage.start == SolarProviderFixture.date("2026-10-27 00:00:00").addingTimeInterval(-3600))
        let history = SolarForecastHistory(file: InMemorySolarFile(), clock: clock)
        let identity = SolarForecastHistoryIdentity(
            accountScopeID: request.scope.accountScopeID, siteID: request.scope.siteID,
            providerID: .openMeteo, fingerprint: batch.fingerprint)
        await history.record(identity: identity, intervals: batch.intervals, fetchedAt: now)
        let past = await history.pastForecast(
            identity: identity, cohort: .sameDay, from: dayStart,
            to: dayStart.addingTimeInterval(12 * 3600), siteTimeZone: request.siteTimeZone)
        #expect(past[dayStart.addingTimeInterval(9 * 3600)] == nil)
        #expect(past[dayStart.addingTimeInterval(10 * 3600)] != nil)
    }
}

actor HeldOpenMeteoTransport: OpenMeteoTransport {
    private var continuation: CheckedContinuation<Void, Never>?
    private var startedWaiter: CheckedContinuation<Void, Never>?
    private var started = false
    private(set) var cancellations = 0
    let body: Data
    init(body: Data) { self.body = body }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        started = true
        startedWaiter?.resume()
        startedWaiter = nil
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation = $0 }
        } onCancel: { Task { await self.didCancel() } }
        let url = try #require(request.url)
        let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
        return (body, response)
    }

    private func didCancel() { cancellations += 1 }

    func waitUntilStarted() async {
        if started { return }
        await withCheckedContinuation { startedWaiter = $0 }
    }

    func release() {
        continuation?.resume()
        continuation = nil
    }
}
