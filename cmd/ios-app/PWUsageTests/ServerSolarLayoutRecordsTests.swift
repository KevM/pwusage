import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("ServerSolarLayoutRecords")
struct ServerSolarLayoutRecordsTests {
    let scope = SolarForecastSiteScope(accountScopeID: "acct", siteID: "s1")
    let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("server-solar-\(UUID().uuidString)", isDirectory: true)
    let clock = SolarTestClock(Date(timeIntervalSince1970: 1_800_000_000))

    func cleanUp() { try? FileManager.default.removeItem(at: directory) }

    func bodyData() throws -> Data {
        let bundle = Bundle(for: SolarFixtureAnchor.self)
        let url = try #require(bundle.url(forResource: "server-solar-system", withExtension: "json"))
        return try Data(contentsOf: url)
    }

    func fetch(etag: String? = "\"v1\"") throws -> SolarSystemFetch {
        let data = try bodyData()
        let system = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
        return .body(system, data: data, etag: etag)
    }

    func makeEnvironment(
        active: String? = "acct", confirmed: Bool = false
    ) -> ServerSolarLayoutRecords.Environment {
        let clock = clock
        return .init(
            isUploadConfirmed: { _ in confirmed }, activeAccountScopeID: { active },
            calendar: Calendar(identifier: .gregorian), now: { clock.now }
        )
    }

    func makeRecords(
        api: (any SolarSetupAPI)?, legacy: SolarLayoutRecordStore? = nil,
        environment: ServerSolarLayoutRecords.Environment? = nil
    ) -> ServerSolarLayoutRecords {
        ServerSolarLayoutRecords(
            api: api, cache: ServerSolarSystemCache(directory: directory), legacy: legacy,
            environment: environment ?? makeEnvironment()
        )
    }

    @Test("A 304 never overwrites a body a write stored meanwhile")
    func notModifiedKeepsBodyStoredByConcurrentWrite() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let cache = ServerSolarSystemCache(directory: directory)
        let records = ServerSolarLayoutRecords(api: api, cache: cache, legacy: nil, environment: makeEnvironment())
        try await records.refresh(scope: scope)
        let newer = try #require(String(bytes: bodyData(), encoding: .utf8))
            .replacingOccurrences(of: "\"latitude\": 37.77", with: "\"latitude\": 37.78")
        let newerData = Data(newer.utf8)
        let newerSystem = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: newerData)
        await api.setNext(.notModified)
        await api.setWriteNext(.body(newerSystem, data: newerData, etag: "\"v2\""))
        await api.holdFetch()
        let refreshing = Task { try await records.refresh(scope: scope) }
        while await !api.fetchIsParked { await Task.yield() }
        let moved = SolarHomeLocation(latitude: 37.78, longitude: -122.42, source: .device)
        try await records.setLocation(moved, scope: scope)
        await api.releaseFetch()
        _ = try await refreshing.value
        let entry = try #require(await cache.entry(scope: scope))
        #expect(entry.etag == "\"v2\"")
        #expect(entry.body == newerData)
    }

    @Test("A record comes from the cached body")
    func recordComesFromCachedBody() async throws {
        defer { cleanUp() }
        let records = makeRecords(api: nil)
        try await records.adopt(try bodyData(), etag: "\"v1\"", scope: scope)
        let record = try #require(try await records.record(scope: scope))
        #expect(record.location?.latitude == 37.77)
        #expect(record.result?.status == .detected)
    }

    @Test("The local record answers until the upload is confirmed")
    func fallsBackToLocalRecordUntilUploadConfirmed() async throws {
        defer { cleanUp() }
        let legacy = SolarLayoutRecordStore(directory: directory.appendingPathComponent("legacy"))
        let home = SolarHomeLocation(latitude: 40.71, longitude: -74.01, source: .device)
        try await legacy.setLocation(home, scope: scope)
        let unconfirmed = makeRecords(api: nil, legacy: legacy, environment: makeEnvironment(confirmed: false))
        #expect(try await unconfirmed.record(scope: scope)?.location?.latitude == 40.71)
        let confirmed = makeRecords(api: nil, legacy: legacy, environment: makeEnvironment(confirmed: true))
        #expect(try await confirmed.record(scope: scope) == nil)
        #expect(try await confirmed.response(scope: scope, historyEnabled: true)
            == .enabled(location: nil, layout: nil, reason: .needsLocation))
    }

    @Test("Refresh stores the body and ETag")
    func refreshStoresBodyAndEtag() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let cache = ServerSolarSystemCache(directory: directory)
        let records = ServerSolarLayoutRecords(api: api, cache: cache, legacy: nil, environment: makeEnvironment())
        let system = try await records.refresh(scope: scope)
        #expect(system != nil)
        let entry = try #require(await cache.entry(scope: scope))
        #expect(entry.etag == "\"v1\"")
        #expect(entry.body == (try bodyData()))
        #expect(entry.fetchedAt == clock.now)
    }

    @Test("Refresh sends the cached ETag and a 304 keeps the body")
    func refreshSendsCachedEtagAnd304KeepsBody() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let cache = ServerSolarSystemCache(directory: directory)
        let records = ServerSolarLayoutRecords(api: api, cache: cache, legacy: nil, environment: makeEnvironment())
        try await records.refresh(scope: scope)
        clock.advance(60)
        await api.setNext(.notModified)
        let system = try await records.refresh(scope: scope)
        #expect(await api.lastEtag == "\"v1\"")
        #expect(system != nil)
        let entry = try #require(await cache.entry(scope: scope))
        #expect(entry.body == (try bodyData()))
        #expect(entry.etag == "\"v1\"")
        #expect(entry.fetchedAt == clock.now)
    }

    @Test("Refresh skips the request while the cache is younger than maxAge")
    func refreshHonorsMaxAge() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let records = makeRecords(api: api)
        try await records.refresh(scope: scope, maxAge: 300)
        clock.advance(100)
        let cached = try await records.refresh(scope: scope, maxAge: 300)
        #expect(cached != nil)
        #expect(await api.calls == ["fetch"])
        clock.advance(300)
        try await records.refresh(scope: scope, maxAge: 300)
        #expect(await api.calls == ["fetch", "fetch"])
    }

    @Test("Saving the location adopts the server's rounded coordinates")
    func setLocationAdoptsServerCoordinates() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let records = makeRecords(api: api)
        let phone = SolarHomeLocation(latitude: 37.7749, longitude: -122.4194, source: .device)
        try await records.setLocation(phone, scope: scope)
        #expect(await api.lastLocation?.latitude == 37.77)
        let record = try #require(try await records.record(scope: scope))
        #expect(record.location?.latitude == 37.77)
        #expect(record.location?.longitude == -122.42)
    }

    @Test("Clearing the manual layout sends a DELETE")
    func clearManualLayoutSendsDelete() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let records = makeRecords(api: api)
        try await records.setManualLayout(nil, scope: scope)
        #expect(await api.calls == ["clearManualLayout"])
    }

    @Test("A response for an account that is no longer active is dropped")
    func dropsResponseForStaleScope() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let cache = ServerSolarSystemCache(directory: directory)
        let changes = SolarChangeLog()
        let records = ServerSolarLayoutRecords(
            api: api, cache: cache, legacy: nil, environment: makeEnvironment(active: "other")
        )
        await records.addOnChange { changes.add($0) }
        #expect(try await records.refresh(scope: scope) == nil)
        await #expect(throws: CancellationError.self) {
            try await records.setLocation(SolarHomeLocation(latitude: 1, longitude: 2, source: .device), scope: scope)
        }
        await #expect(throws: CancellationError.self) { try await records.restartOnboarding(scope: scope) }
        await #expect(throws: CancellationError.self) {
            try await records.adopt(try bodyData(), etag: nil, scope: scope)
        }
        #expect(await cache.entry(scope: scope) == nil)
        #expect(changes.all.isEmpty)
    }

    @Test("A cached answer is not served to an account that is no longer active")
    func staleScopeGetsNoCachedAnswer() async throws {
        defer { cleanUp() }
        try await makeRecords(api: nil).adopt(try bodyData(), etag: nil, scope: scope)
        let stale = makeRecords(api: nil, environment: makeEnvironment(active: nil))
        #expect(try await stale.refresh(scope: scope, maxAge: 300) == nil)
        #expect(try await stale.refresh(scope: scope) == nil)
    }

    @Test("onChange fires when a stored body differs, and not for the same body again")
    func onChangeFiresOnlyForANewBody() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let records = makeRecords(api: api)
        let changes = SolarChangeLog()
        await records.addOnChange { changes.add($0) }
        try await records.restartOnboarding(scope: scope)
        #expect(changes.all == [scope])
        try await records.refresh(scope: scope)
        #expect(changes.all == [scope])
        await api.setNext(try SolarSetupFixture.fetch(latitude: 40.5, longitude: -100.5))
        try await records.refresh(scope: scope)
        #expect(changes.all == [scope, scope])
    }

    @Test("The cache survives a new instance")
    func cacheSurvivesNewInstance() async throws {
        defer { cleanUp() }
        try await makeRecords(api: nil).adopt(try bodyData(), etag: "\"v1\"", scope: scope)
        let reopened = makeRecords(api: nil)
        #expect(await reopened.system(scope: scope) != nil)
        try await reopened.removeAll()
        #expect(await makeRecords(api: nil).system(scope: scope) == nil)
    }

    private func newerBody() throws -> (data: Data, fetch: SolarSystemFetch) {
        let text = try #require(String(bytes: bodyData(), encoding: .utf8))
            .replacingOccurrences(of: "\"latitude\": 37.77", with: "\"latitude\": 37.78")
        let data = Data(text.utf8)
        let system = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
        return (data, .body(system, data: data, etag: "\"v2\""))
    }

    @Test("A slow 200 read never overwrites a body a write stored meanwhile")
    func slowReadDoesNotOverwriteWrite() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let cache = ServerSolarSystemCache(directory: directory)
        let records = ServerSolarLayoutRecords(api: api, cache: cache, legacy: nil, environment: makeEnvironment())
        try await records.refresh(scope: scope)
        let newer = try newerBody()
        await api.setNext(try fetch(etag: "\"stale\""))
        await api.setWriteNext(newer.fetch)
        await api.holdFetch()
        let refreshing = Task { try await records.refresh(scope: scope) }
        while await !api.fetchIsParked { await Task.yield() }
        let moved = SolarHomeLocation(latitude: 37.78, longitude: -122.42, source: .device)
        try await records.setLocation(moved, scope: scope)
        await api.releaseFetch()
        _ = try await refreshing.value
        let entry = try #require(await cache.entry(scope: scope))
        #expect(entry.etag == "\"v2\"")
        #expect(entry.body == newer.data)
    }

    @Test("Refresh sends no ETag when the cached body cannot be decoded")
    func undecodableCachedBodySendsNoEtag() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let cache = ServerSolarSystemCache(directory: directory)
        try await cache.store(
            .init(body: Data("not json".utf8), etag: "\"junk\"", fetchedAt: clock.now), scope: scope)
        let records = ServerSolarLayoutRecords(api: api, cache: cache, legacy: nil, environment: makeEnvironment())
        let system = try await records.refresh(scope: scope)
        #expect(await api.lastEtag == nil)
        #expect(system != nil)
        #expect(try await cache.entry(scope: scope)?.body == bodyData())
    }

    @Test("A body stored just as the account signs out does not stay in the cache")
    func signOutDuringStoreRemovesTheEntry() async throws {
        defer { cleanUp() }
        let api = FakeSolarSetupAPI(next: try fetch())
        let cache = ServerSolarSystemCache(directory: directory)
        let active = SolarActiveAccount("acct")
        let environment = ServerSolarLayoutRecords.Environment(
            isUploadConfirmed: { _ in false }, activeAccountScopeID: { active.value },
            // Building the entry is the last step before the store suspends: sign out there.
            calendar: Calendar(identifier: .gregorian), now: { active.value = nil; return Date() })
        let records = ServerSolarLayoutRecords(api: api, cache: cache, legacy: nil, environment: environment)
        try await records.setLocation(SolarHomeLocation(latitude: 1, longitude: 2, source: .device), scope: scope)
        #expect(await cache.entry(scope: scope) == nil)
    }

    @Test("Every observer hears about a change")
    func severalObserversAllHearChanges() async throws {
        defer { cleanUp() }
        let records = makeRecords(api: FakeSolarSetupAPI(next: try fetch()))
        let first = SolarChangeLog()
        let second = SolarChangeLog()
        await records.addOnChange { first.add($0) }
        await records.addOnChange { second.add($0) }
        try await records.restartOnboarding(scope: scope)
        #expect(first.all == [scope])
        #expect(second.all == [scope])
    }
}

/// The account the test pretends is signed in; the environment closures read it.
final class SolarActiveAccount: @unchecked Sendable {
    private let lock = NSLock()
    private var current: String?
    init(_ value: String?) { current = value }
    var value: String? {
        get { lock.withLock { current } }
        set { lock.withLock { current = newValue } }
    }
}
