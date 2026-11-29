import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Stands in for the iCloud sync: `onAwait` can make a record appear, as the one-time fetch would.
private final class FakeInitialFetch: SolarCloudInitialFetching, @unchecked Sendable {
    private let lock = NSLock()
    private var awaits = 0
    private let onAwait: @Sendable () async -> Void
    init(onAwait: @escaping @Sendable () async -> Void = {}) { self.onAwait = onAwait }
    var awaitCount: Int { lock.withLock { awaits } }
    func awaitInitialFetch() async {
        lock.withLock { awaits += 1 }
        await onAwait()
    }
}

@Suite("Solar setup migration")
struct SolarSetupMigrationTests {
    private let account = "acct"
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private let phoneHome = SolarHomeLocation(latitude: 43.39, longitude: -87.88, source: .device)

    private struct Rig {
        let migration: SolarSetupMigration
        let api: FakeSolarSetupAPI
        let records: SolarLayoutRecordStore
        let setup: ServerSolarLayoutRecords
        let ledger: SolarSetupUploadLedger
        let cloud: FakeInitialFetch
    }

    private func scope(_ site: String) -> SolarForecastSiteScope {
        SolarForecastSiteScope(accountScopeID: account, siteID: site)
    }

    private func rig(
        answer: Result<SolarSetupImport, any Error>? = nil, cloud: FakeInitialFetch = FakeInitialFetch()
    ) throws -> Rig {
        let api = FakeSolarSetupAPI(next: .notModified)
        let records = SolarLayoutRecordStore(directory: folder.appendingPathComponent("records")) { nil }
        let ledger = SolarSetupUploadLedger(fileURL: folder.appendingPathComponent("ledger.json"))
        let environment = ServerSolarLayoutRecords.Environment(
            isUploadConfirmed: { await ledger.isUploaded($0) }, activeAccountScopeID: { "acct" },
            calendar: Calendar(identifier: .gregorian), now: Date.init
        )
        let setup = ServerSolarLayoutRecords(
            api: api, cache: ServerSolarSystemCache(directory: folder.appendingPathComponent("cache")),
            legacy: records, environment: environment
        )
        let migration = SolarSetupMigration(
            api: api, records: records, cloud: cloud, setup: setup, ledger: ledger,
            calendar: Calendar(identifier: .gregorian)
        )
        return Rig(migration: migration, api: api, records: records, setup: setup, ledger: ledger, cloud: cloud)
    }

    /// The shared solar-system fixture with the import's `applied` and `rejected` added.
    private func importAnswer(rejectedManual: String? = nil) throws -> SolarSetupImport {
        let url = try #require(Bundle(for: SolarFixtureAnchor.self)
            .url(forResource: "server-solar-system", withExtension: "json"))
        var root = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        root["applied"] = ["location": true, "manualLayout": false, "result": false]
        root["rejected"] = rejectedManual.map { ["manualLayout": $0] } ?? [:]
        let data = try JSONSerialization.data(withJSONObject: root)
        let result = try MobileContractDecoder.make().decode(ServerSolarImport.self, from: data)
        return SolarSetupImport(result: result, data: data, etag: "\"i1\"")
    }

    @Test("Each site uploads once; a second run sends nothing")
    func uploadsEachSiteOnce() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let rig = try rig()
        await rig.api.setImportAnswer(.success(try importAnswer()))
        try await rig.records.setLocation(phoneHome, scope: scope("s1"))

        await rig.migration.run(accountScopeID: account, siteIDs: ["s1", "s2"])
        #expect(await rig.api.imports.map(\.siteID) == ["s1", "s2"])
        #expect(await rig.api.imports.first?.upload.location?.latitude == 43.39)

        await rig.migration.run(accountScopeID: account, siteIDs: ["s1", "s2"])
        #expect(await rig.api.imports.count == 2)
        #expect(await rig.ledger.isUploaded(scope("s1")))
        #expect(await rig.ledger.isUploaded(scope("s2")))
    }

    @Test("A site with no record still sends an empty body, which starts server onboarding")
    func emptyRecordSendsEmptyBody() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let rig = try rig()
        await rig.api.setImportAnswer(.success(try importAnswer()))

        await rig.migration.run(accountScopeID: account, siteIDs: ["s1"])

        let sent = try #require(await rig.api.imports.first)
        #expect(sent.upload.isEmpty)
        #expect(await rig.ledger.isUploaded(scope("s1")))
    }

    @Test("With no local record the one-time iCloud read is awaited, then the record is read again")
    func readsICloudOnceWhenNoLocalRecord() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = SolarLayoutRecordStore(directory: folder.appendingPathComponent("records")) { nil }
        let home = phoneHome
        let cloud = FakeInitialFetch { try? await store.setLocation(home, scope: scope("s1")) }
        let api = FakeSolarSetupAPI(next: .notModified)
        await api.setImportAnswer(.success(try importAnswer()))
        let ledger = SolarSetupUploadLedger(fileURL: folder.appendingPathComponent("ledger.json"))
        let setup = ServerSolarLayoutRecords(
            api: api, cache: ServerSolarSystemCache(directory: folder.appendingPathComponent("cache")),
            legacy: store, environment: .init(
                isUploadConfirmed: { _ in false }, activeAccountScopeID: { "acct" },
                calendar: .current, now: Date.init
            )
        )
        let migration = SolarSetupMigration(api: api, records: store, cloud: cloud, setup: setup, ledger: ledger)

        await migration.run(accountScopeID: account, siteIDs: ["s1", "s2"])

        #expect(cloud.awaitCount == 1)
        let first = try #require(await api.imports.first)
        #expect(first.upload.location?.latitude == 43.39)
    }

    @Test("A record already on the phone never waits for iCloud")
    func localRecordSkipsTheICloudWait() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let rig = try rig()
        await rig.api.setImportAnswer(.success(try importAnswer()))
        try await rig.records.setLocation(phoneHome, scope: scope("s1"))

        await rig.migration.run(accountScopeID: account, siteIDs: ["s1"])

        #expect(rig.cloud.awaitCount == 0)
    }

    @Test("Sign-in, transport and server failures leave the site unmarked for the next activation",
          arguments: [
              PWUsageAPIError.signInRequired, PWUsageAPIError.recoverableServerError(statusCode: 503),
              PWUsageAPIError.invalidResponse
          ])
    func failureRetriesNextActivation(error: PWUsageAPIError) async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let rig = try rig()
        await rig.api.setImportAnswer(.failure(error))

        await rig.migration.run(accountScopeID: account, siteIDs: ["s1"])
        #expect(await rig.ledger.isUploaded(scope("s1")) == false)

        await rig.api.setImportAnswer(.success(try importAnswer()))
        await rig.migration.run(accountScopeID: account, siteIDs: ["s1"])
        #expect(await rig.api.imports.count == 2)
        #expect(await rig.ledger.isUploaded(scope("s1")))
    }

    @Test("A network error stops the run and leaves every site unmarked")
    func transportErrorRetriesNextActivation() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let rig = try rig()
        await rig.api.setImportAnswer(.failure(URLError(.notConnectedToInternet)))

        await rig.migration.run(accountScopeID: account, siteIDs: ["s1", "s2"])
        #expect(await rig.api.imports.count == 1)
        #expect(await rig.ledger.isUploaded(scope("s1")) == false)

        await rig.api.setImportAnswer(.success(try importAnswer()))
        await rig.migration.run(accountScopeID: account, siteIDs: ["s1", "s2"])
        #expect(await rig.api.imports.count == 3)
        #expect(await rig.ledger.isUploaded(scope("s2")))
    }

    @Test("A refusal the server will repeat marks the site done")
    func clientErrorMarksDone() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let rig = try rig()
        await rig.api.setImportAnswer(.failure(PWUsageAPIError.requestRejected(statusCode: 422, message: "no")))

        await rig.migration.run(accountScopeID: account, siteIDs: ["s1"])
        await rig.migration.run(accountScopeID: account, siteIDs: ["s1"])

        #expect(await rig.api.imports.count == 1)
        #expect(await rig.ledger.isUploaded(scope("s1")))
    }

    @Test("After the upload the record is the server's, not the phone's")
    func adoptsServerResponse() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let rig = try rig()
        await rig.api.setImportAnswer(.success(try importAnswer(rejectedManual: "Include at most 10 systems.")))
        try await rig.records.setLocation(phoneHome, scope: scope("s1"))
        #expect(try await rig.setup.record(scope: scope("s1"))?.location?.latitude == 43.39)

        await rig.migration.run(accountScopeID: account, siteIDs: ["s1"])

        let adopted = try #require(await rig.setup.record(scope: scope("s1")))
        #expect(adopted.location?.latitude == 37.77)
    }

    @Test("A cancelled run stops before the next site")
    func cancelledRunStops() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let rig = try rig()
        await rig.api.setImportAnswer(.success(try importAnswer()))
        let migration = rig.migration
        let account = account

        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            await migration.run(accountScopeID: account, siteIDs: ["s1", "s2"])
        }
        await task.value

        #expect(await rig.api.imports.isEmpty)
    }

    @MainActor
    @Test("A second run while one is going does nothing")
    func overlappingRunIsIgnored() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let gate = AwaitGate()
        let rig = try rig(cloud: FakeInitialFetch { await gate.wait() })
        await rig.api.setImportAnswer(.success(try importAnswer()))
        let migration = rig.migration
        let account = account

        let first = Task { await migration.run(accountScopeID: account, siteIDs: ["s1"]) }
        try await eventually(timeout: .seconds(5)) { rig.cloud.awaitCount == 1 }
        await migration.run(accountScopeID: account, siteIDs: ["s1"])
        #expect(await rig.api.imports.isEmpty)

        await gate.open()
        await first.value
        #expect(await rig.api.imports.count == 1)
    }
}

private actor AwaitGate {
    private var isOpen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        guard !isOpen else { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    func open() {
        isOpen = true
        waiting.forEach { $0.resume() }
        waiting.removeAll()
    }
}
