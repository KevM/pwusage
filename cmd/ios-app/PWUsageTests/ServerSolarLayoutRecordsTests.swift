import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

actor FakeSolarSetupAPI: SolarSetupAPI {
    var next: SolarSystemFetch
    private(set) var calls: [String] = []
    private(set) var lastEtag: String?
    private(set) var lastLocation: SolarHomeLocation?

    init(next: SolarSystemFetch) { self.next = next }

    func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch {
        calls.append("fetch")
        lastEtag = etag
        return next
    }

    func saveLocation(_ location: SolarHomeLocation, siteID: String) async throws -> SolarSystemFetch {
        calls.append("saveLocation")
        lastLocation = location
        return next
    }

    func clearLocation(siteID: String) async throws -> SolarSystemFetch { calls.append("clearLocation"); return next }
    func saveManualLayout(_ layout: ServerManualLayout, siteID: String) async throws -> SolarSystemFetch {
        calls.append("saveManualLayout"); return next
    }

    func clearManualLayout(siteID: String) async throws -> SolarSystemFetch {
        calls.append("clearManualLayout"); return next
    }

    func importSolarSetup(_ upload: SolarSetupUpload, siteID: String) async throws -> SolarSetupImport {
        throw PWUsageAPIError.invalidResponse
    }

    func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge { .accepted }
    func restartOnboarding(siteID: String) async throws -> SolarSystemFetch {
        calls.append("restart"); return next
    }

    func setNext(_ fetch: SolarSystemFetch) { next = fetch }
}

final class SolarTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Date
    init(_ value: Date) { self.value = value }
    var now: Date { lock.withLock { value } }
    func advance(_ seconds: TimeInterval) { lock.withLock { value = value.addingTimeInterval(seconds) } }
}

final class SolarChangeLog: @unchecked Sendable {
    private let lock = NSLock()
    private var scopes: [SolarForecastSiteScope] = []
    func add(_ scope: SolarForecastSiteScope) { lock.withLock { scopes.append(scope) } }
    var all: [SolarForecastSiteScope] { lock.withLock { scopes } }
}

final class SolarFixtureAnchor {}

@Suite("ServerSolarLayoutRecords")
struct ServerSolarLayoutRecordsTests {
    let scope = SolarForecastSiteScope(accountScopeID: "acct", siteID: "s1")
    let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("server-solar-\(UUID().uuidString)", isDirectory: true)
    let clock = SolarTestClock(Date(timeIntervalSince1970: 1_800_000_000))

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

    @Test("A record comes from the cached body")
    func recordComesFromCachedBody() async throws {
        let records = makeRecords(api: nil)
        try await records.adopt(try bodyData(), etag: "\"v1\"", scope: scope)
        let record = try #require(try await records.record(scope: scope))
        #expect(record.location?.latitude == 37.77)
        #expect(record.result?.status == .detected)
    }

    @Test("The local record answers until the upload is confirmed")
    func fallsBackToLocalRecordUntilUploadConfirmed() async throws {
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
        let api = FakeSolarSetupAPI(next: try fetch())
        let records = makeRecords(api: api)
        try await records.setManualLayout(nil, scope: scope)
        #expect(await api.calls == ["clearManualLayout"])
    }

    @Test("A response for an account that is no longer active is dropped")
    func dropsResponseForStaleScope() async throws {
        let api = FakeSolarSetupAPI(next: try fetch())
        let cache = ServerSolarSystemCache(directory: directory)
        let changes = SolarChangeLog()
        let records = ServerSolarLayoutRecords(
            api: api, cache: cache, legacy: nil, environment: makeEnvironment(active: "other")
        )
        await records.setOnChange { changes.add($0) }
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

    @Test("onChange fires after a write")
    func onChangeFiresAfterWrite() async throws {
        let api = FakeSolarSetupAPI(next: try fetch())
        let records = makeRecords(api: api)
        let changes = SolarChangeLog()
        await records.setOnChange { changes.add($0) }
        try await records.restartOnboarding(scope: scope)
        #expect(changes.all == [scope])
        try await records.refresh(scope: scope)
        #expect(changes.all == [scope, scope])
    }

    @Test("The cache survives a new instance")
    func cacheSurvivesNewInstance() async throws {
        try await makeRecords(api: nil).adopt(try bodyData(), etag: "\"v1\"", scope: scope)
        let reopened = makeRecords(api: nil)
        #expect(await reopened.system(scope: scope) != nil)
        try await reopened.removeAll()
        #expect(await makeRecords(api: nil).system(scope: scope) == nil)
    }
}
