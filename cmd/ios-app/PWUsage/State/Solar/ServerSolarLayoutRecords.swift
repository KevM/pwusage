import Foundation
import PWUsageCore

/// Why a write could not reach the server.
enum ServerSolarLayoutRecordsError: Error, Equatable {
    /// No API is configured yet: the app has not signed in.
    case unavailable
}

/// The server's solar setup as the app's layout record source: reads come from the on-device copy
/// of the last body, writes go to the server and adopt what it answers.
actor ServerSolarLayoutRecords: SolarLayoutRecordSource {
    /// What the actor reads from the outside world, so tests can pin each piece.
    struct Environment: Sendable {
        /// Whether the one-time import for the scope has been confirmed by the server.
        var isUploadConfirmed: @Sendable (SolarForecastSiteScope) async -> Bool
        var activeAccountScopeID: @Sendable () -> String?
        var calendar: Calendar
        var now: @Sendable () -> Date

        static let live = Environment(
            isUploadConfirmed: { await SolarSetupUploadLedger.shared.isUploaded($0) },
            activeAccountScopeID: { UserDefaults.standard.string(forKey: PWUsageAppModel.accountScopeDefaultsKey) },
            calendar: .current,
            now: Date.init
        )
    }

    /// Has no API until `PWUsageApp` calls `configure(api:)`: no shared API instance exists to reach.
    static let shared = ServerSolarLayoutRecords(
        api: nil, cache: ServerSolarSystemCache(), legacy: .shared, environment: .live
    )

    private var api: (any SolarSetupAPI)?
    private let cache: ServerSolarSystemCache
    private let legacy: SolarLayoutRecordStore?
    private let environment: Environment
    private var observers: [@Sendable (SolarForecastSiteScope) -> Void] = []
    /// Per scope: writes started, and the newest started write whose body is (or is being) stored. A
    /// read that began before a later write stored, or an older write answering late, must not
    /// overwrite the newer body.
    private var writesStarted: [SolarForecastSiteScope: Int] = [:]
    private var writesStored: [SolarForecastSiteScope: Int] = [:]

    init(
        api: (any SolarSetupAPI)?, cache: ServerSolarSystemCache,
        legacy: SolarLayoutRecordStore?, environment: Environment
    ) {
        self.api = api
        self.cache = cache
        self.legacy = legacy
        self.environment = environment
    }

    func configure(api: (any SolarSetupAPI)?) {
        self.api = api
    }

    /// Calls `handler` after this instance stores a body that differs from the cached one, for any
    /// scope. Observers stay for the life of the instance, so each caller holds itself weakly.
    func addOnChange(_ handler: @escaping @Sendable (SolarForecastSiteScope) -> Void) {
        observers.append(handler)
    }

    // MARK: - Reads (no network)

    func system(scope: SolarForecastSiteScope) async -> ServerSolarSystem? {
        guard let entry = await cache.entry(scope: scope) else { return nil }
        return Self.decode(entry)
    }

    private static func decode(_ entry: Entry) -> ServerSolarSystem? {
        try? MobileContractDecoder.make().decode(ServerSolarSystem.self, from: entry.body)
    }

    func record(scope: SolarForecastSiteScope) async throws -> SolarLayoutRecord? {
        if let row = await system(scope: scope)?.solarLayout {
            return SolarLayoutRecord(server: row, siteID: scope.siteID, calendar: environment.calendar)
        }
        // Until the server confirms the import, the phone's own record is still the truth.
        guard await !environment.isUploadConfirmed(scope) else { return nil }
        return try await legacy?.record(scope: scope)
    }

    func response(scope: SolarForecastSiteScope, historyEnabled: Bool) async throws -> MobileSolarLayoutResponse {
        guard historyEnabled else { return .disabled }
        guard let record = try await record(scope: scope) else {
            return .enabled(location: nil, layout: nil, reason: .needsLocation)
        }
        return record.response(historyEnabled: true)
    }

    // MARK: - Refresh

    /// Asks the server for the system unless the cached copy is younger than `maxAge`. Returns the
    /// cached system when it cannot ask, and nil when the scope is no longer the active account's.
    @discardableResult
    func refresh(
        scope: SolarForecastSiteScope, acknowledgingReveal: Bool = false, maxAge: TimeInterval = 0
    ) async throws -> ServerSolarSystem? {
        let entry = await cache.entry(scope: scope)
        guard isActive(scope) else { return nil }
        if let entry, maxAge > 0, environment.now().timeIntervalSince(entry.fetchedAt) < maxAge {
            return await system(scope: scope)
        }
        guard let api else { return await system(scope: scope) }
        // A body that cannot be decoded is not worth an ETag: a 304 would keep it for ever.
        let validators = entry.flatMap { Self.decode($0) == nil ? nil : $0.etag }
        let storedAtStart = writesStored[scope, default: 0]
        let fetch = try await api.fetchSolarSystem(
            siteID: scope.siteID, etag: validators, acknowledgingReveal: acknowledgingReveal
        )
        guard isActive(scope) else { return nil }
        guard case .body(let system, let data, let etag) = fetch else {
            // Never write the pre-request snapshot: a write may have stored a newer body meanwhile.
            if let entry { try await cache.touch(scope: scope, ifEtag: entry.etag, at: environment.now()) }
            return await self.system(scope: scope)
        }
        // A write stored a newer body while this read was in flight: keep it.
        guard writesStored[scope, default: 0] == storedAtStart else { return await self.system(scope: scope) }
        try await store(data, etag: etag, scope: scope)
        return system
    }

    // MARK: - Writes

    func setLocation(_ location: SolarHomeLocation, scope: SolarForecastSiteScope) async throws {
        try await write(scope) { try await $0.saveLocation(location.rounded, siteID: scope.siteID) }
    }

    /// Stores the owner's layout, or clears it with nil.
    func setManualLayout(_ layout: ManualSolarLayout?, scope: SolarForecastSiteScope) async throws {
        let calendar = environment.calendar
        try await write(scope) { api in
            guard let layout else { return try await api.clearManualLayout(siteID: scope.siteID) }
            return try await api.saveManualLayout(ServerManualLayout(layout, calendar: calendar), siteID: scope.siteID)
        }
    }

    func restartOnboarding(scope: SolarForecastSiteScope) async throws {
        try await write(scope) { try await $0.restartOnboarding(siteID: scope.siteID) }
    }

    /// Orders a write the caller sends itself (the one-time import): take it before the request, so
    /// a save that starts meanwhile counts as newer.
    func reserveWrite(scope: SolarForecastSiteScope) -> Int {
        beginWrite(scope)
    }

    /// Takes a body the caller already holds, from the one-time import or demo seeding. With a
    /// `ticket` from `reserveWrite`, a newer write's body is kept instead; returns whether it stored.
    @discardableResult
    func adopt(_ data: Data, etag: String?, scope: SolarForecastSiteScope, ticket: Int? = nil) async throws -> Bool {
        guard isActive(scope) else { throw CancellationError() }
        _ = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
        return try await storeWrite(data, etag: etag, scope: scope, ticket: ticket ?? beginWrite(scope))
    }

    func removeAll() async throws {
        writesStarted.removeAll()
        writesStored.removeAll()
        try await cache.removeAll()
    }

    // MARK: - Private

    private func write(
        _ scope: SolarForecastSiteScope, _ send: (any SolarSetupAPI) async throws -> SolarSystemFetch
    ) async throws {
        guard let api else { throw ServerSolarLayoutRecordsError.unavailable }
        let ticket = beginWrite(scope)
        let fetch = try await send(api)
        guard isActive(scope) else { throw CancellationError() }
        guard case .body(_, let data, let etag) = fetch else { throw PWUsageAPIError.invalidResponse }
        try await storeWrite(data, etag: etag, scope: scope, ticket: ticket)
    }

    private func beginWrite(_ scope: SolarForecastSiteScope) -> Int {
        let ticket = writesStarted[scope, default: 0] + 1
        writesStarted[scope] = ticket
        return ticket
    }

    /// Stores a write's body unless a write that started after it already stored its own.
    @discardableResult
    private func storeWrite(
        _ data: Data, etag: String?, scope: SolarForecastSiteScope, ticket: Int
    ) async throws -> Bool {
        guard ticket > writesStored[scope, default: 0] else { return false }
        writesStored[scope] = ticket
        try await store(data, etag: etag, scope: scope)
        return true
    }

    private func store(_ data: Data, etag: String?, scope: SolarForecastSiteScope) async throws {
        let changed = await cache.entry(scope: scope)?.body != data
        try await cache.store(Entry(body: data, etag: etag, fetchedAt: environment.now()), scope: scope)
        // The store suspended: the account may have signed out since the response arrived, and its
        // body must not wait there for the next account.
        guard isActive(scope) else { return try await cache.remove(scope: scope) }
        // Observers reread on a change; the same body again must not start another read.
        if changed { for observer in observers { observer(scope) } }
    }

    /// A response for an account that has since signed out must not land in the next account's cache.
    private func isActive(_ scope: SolarForecastSiteScope) -> Bool {
        environment.activeAccountScopeID() == scope.accountScopeID
    }

    private typealias Entry = ServerSolarSystemCache.Entry
}
