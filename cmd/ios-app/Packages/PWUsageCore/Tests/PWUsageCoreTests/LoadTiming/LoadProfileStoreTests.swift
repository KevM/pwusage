import Foundation
@testable import PWUsageCore
import Testing

@Suite("Load Profile Store Tests")
struct LoadProfileStoreTests {
    @Test("Loads the server's Jobs on refresh")
    @MainActor
    func loadsFromServer() async {
        let fixture = await JobsStoreFixture(loaded: false)
        #expect(fixture.store.loadState == .loading)
        #expect(fixture.store.profiles.isEmpty)
        await fixture.store.refresh()
        #expect(fixture.store.profiles.map(\.id) ==
            ["car", "dishwasher", "washer", "dryer", "washer-dryer-combo", "custom-example"])
        #expect(fixture.store.loadState == .loaded)
        #expect(fixture.store.selectedProfileID == "car")
        #expect(fixture.store.lastEVProfileID == "car")
        #expect(fixture.store.profile(id: "car")?.carSettings?.capacityKwh == 60)
        #expect(fixture.store.profile(id: "dishwasher")?.energyKwh == 5)
        #expect(fixture.store.profiles.map(\.name) ==
            ["Charge the car", "Wash the dishes", "Wash the laundry", "Dry the laundry",
             "Wash and dry the laundry", "Bake bread"])
    }

    @Test("Shows the cached list first, then the server's")
    @MainActor
    func showsCacheThenServer() async {
        let cached = SiteJob.starters().filter { $0.id == "dishwasher" }
        let fixture = await JobsStoreFixture(cached: cached, loaded: false)
        #expect(fixture.store.profiles.map(\.id) == ["dishwasher"])
        #expect(fixture.store.loadState == .loaded)
        await fixture.store.refresh()
        #expect(fixture.store.profiles.count == 6)
    }

    @Test("refreshIfStale fetches at most once a minute")
    @MainActor
    func refreshIfStaleThrottles() async {
        let clock = TestClock()
        let fixture = await JobsStoreFixture(loaded: false, now: { clock.now })
        await fixture.store.refreshIfStale()
        #expect(await fixture.transport.fetchCount == 1)
        clock.advance(by: 30)
        await fixture.store.refreshIfStale()
        #expect(await fixture.transport.fetchCount == 1)
        clock.advance(by: 31)
        await fixture.store.refreshIfStale()
        #expect(await fixture.transport.fetchCount == 2)
    }

    @Test("A fresh cache counts as a recent fetch")
    @MainActor
    func freshCacheSkipsRefreshIfStale() async {
        let fixture = await JobsStoreFixture(cached: SiteJob.starters(), loaded: false)
        await fixture.store.refreshIfStale()
        #expect(await fixture.transport.fetchCount == 0)
    }

    @Test("A failed fetch keeps the cached list on screen")
    @MainActor
    func fetchFailureWithCacheShowsCached() async {
        let cached = SiteJob.starters().filter { $0.id == "dishwasher" }
        let fixture = await JobsStoreFixture(cached: cached, loaded: false)
        await fixture.transport.failFetches(with: URLError(.notConnectedToInternet))
        await fixture.store.refresh()
        #expect(fixture.store.loadState == .showingCached)
        #expect(fixture.store.profiles.map(\.id) == ["dishwasher"])
    }

    @Test("A failed fetch with nothing cached is a failure")
    @MainActor
    func fetchFailureWithoutCacheFails() async {
        let fixture = await JobsStoreFixture(loaded: false)
        await fixture.transport.failFetches(with: URLError(.notConnectedToInternet))
        await fixture.store.refresh()
        #expect(fixture.store.loadState == .failed)
        #expect(fixture.store.profiles.isEmpty)
    }

    @Test("An empty server list is loaded, not failed")
    @MainActor
    func emptyServerListIsLoadedNotFailed() async {
        let fixture = await JobsStoreFixture(server: [])
        #expect(fixture.store.loadState == .loaded)
        #expect(fixture.store.profiles.isEmpty)
        #expect(fixture.store.selectedProfileID == nil)
    }

    @Test("Creates, renames, edits, and deletes custom loads")
    @MainActor
    func managesCustomLoads() async throws {
        let fixture = await JobsStoreFixture()
        let created = try await fixture.store.addProfile(
            NewProfile(name: "Pool pump", kind: .custom, energyKwh: 4, durationHours: 2))
        #expect(UUID(uuidString: created.id) != nil)
        #expect(fixture.store.profile(id: created.id) == created)
        try fixture.store.editProfile(id: created.id, edit: ProfileEdit(
            name: "Pool pump (summer)", energyKwh: 5, durationHours: 3))
        let edited = try #require(fixture.store.profile(id: created.id))
        #expect(edited.name == "Pool pump (summer)")
        #expect(edited.energyKwh == 5)
        #expect(edited.durationHours == 3)
        try fixture.store.deleteProfile(id: created.id)
        #expect(fixture.store.profile(id: created.id) == nil)
        await fixture.store.waitUntilIdle()
        #expect(await fixture.transport.jobs.contains { $0.id == created.id } == false)
    }

    @Test("Edits starter jobs like any other job")
    @MainActor
    func editsStarterJobs() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.editProfile(id: "dishwasher", edit: ProfileEdit(
            name: "Dishwasher", energyKwh: 6, durationHours: 4))
        #expect(fixture.store.profile(id: "dishwasher")?.energyKwh == 6)
        await fixture.store.waitUntilIdle()
        #expect(await fixture.transport.jobs.first { $0.id == "dishwasher" }?.energyKwh == 6)
    }

    @Test("Deletes any job, starter or custom")
    @MainActor
    func deletesAnyJob() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.deleteProfile(id: "car")
        try fixture.store.deleteProfile(id: "dishwasher")
        #expect(fixture.store.profile(id: "car") == nil)
        #expect(fixture.store.profile(id: "dishwasher") == nil)
        #expect(throws: LoadProfileError.profileNotFound) { try fixture.store.deleteProfile(id: "car") }
    }

    @Test("Deleting every job leaves an empty list")
    @MainActor
    func deletingAllJobsLeavesEmpty() async throws {
        let fixture = await JobsStoreFixture()
        for profile in fixture.store.profiles { try fixture.store.deleteProfile(id: profile.id) }
        #expect(fixture.store.selectedProfileID == nil)
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.profiles.isEmpty)
        #expect(await fixture.transport.jobs.isEmpty)
        #expect(fixture.store.loadState == .loaded)
    }

    @Test("Deleting the selected job selects the first remaining one")
    @MainActor
    func deletingSelectedJobSelectsFirstRemaining() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        try store.selectProfile(id: "washer")
        try store.deleteProfile(id: "washer")
        #expect(store.selectedProfileID == "car")
        try store.selectProfile(id: "dryer")
        try store.deleteProfile(id: "car")
        #expect(store.selectedProfileID == "dryer")
        await store.waitUntilIdle()
        #expect(store.selectedProfileID == "dryer")
    }

    @Test("Selecting the selected job sends nothing")
    @MainActor
    func selectingTheSelectedJobIsANoOp() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.selectProfile(id: "car")
        await fixture.store.waitUntilIdle()
        #expect(await fixture.transport.sentRequests.isEmpty)
    }

    @Test("Reorders built-in and custom profiles together without changing selection")
    @MainActor
    func reordersAllProfilesAcrossKinds() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        try store.selectProfile(id: "washer")
        let customIndex = try #require(store.profiles.firstIndex { $0.id == "custom-example" })

        store.moveProfiles(fromOffsets: IndexSet(integer: customIndex), toOffset: 0)

        #expect(store.profiles.first?.id == "custom-example")
        #expect(store.selectedProfileID == "washer")
        await store.waitUntilIdle()
        #expect(await fixture.transport.jobs.map(\.id) == store.profiles.map(\.id))
        #expect(store.selectedProfileID == "washer")
    }

    @Test("Rejects malformed values before anything is sent")
    @MainActor
    func validatesLocally() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        await #expect(throws: LoadProfileError.self) {
            try await store.addProfile(NewProfile(name: "  ", kind: .custom, energyKwh: 2, durationHours: 1))
        }
        await #expect(throws: LoadProfileError.self) {
            try await store.addProfile(NewProfile(name: "Bad", kind: .custom, energyKwh: .infinity, durationHours: 1))
        }
        await #expect(throws: LoadProfileError.self) {
            try await store.addProfile(NewProfile(name: "Bad", kind: .custom, energyKwh: 2, durationHours: 0))
        }
        var invalidCar = try #require(store.profile(id: "car"))
        invalidCar.carSettings?.targetStateOfCharge = -1
        #expect(throws: LoadProfileError.self) {
            try store.editProfile(id: "car", edit: ProfileEdit(
                energyKwh: invalidCar.energyKwh, durationHours: invalidCar.durationHours,
                carSettings: invalidCar.carSettings))
        }
        invalidCar.carSettings = CarLoadSettings(capacityKwh: 201, initialStateOfCharge: 0,
                                                 targetStateOfCharge: 100, chargingLevel: .level1)
        #expect(throws: LoadProfileError.self) {
            try store.editProfile(id: "car", edit: ProfileEdit(
                energyKwh: invalidCar.energyKwh, durationHours: invalidCar.durationHours,
                carSettings: invalidCar.carSettings))
        }
        invalidCar.carSettings?.initialStateOfCharge = 81
        invalidCar.carSettings?.capacityKwh = 60
        invalidCar.carSettings?.targetStateOfCharge = 80
        #expect(throws: LoadProfileError.self) {
            try store.editProfile(id: "car", edit: ProfileEdit(
                energyKwh: invalidCar.energyKwh, durationHours: invalidCar.durationHours,
                carSettings: invalidCar.carSettings))
        }
        #expect(await fixture.transport.sentRequests.isEmpty)
    }

    @Test("Trims names when creating")
    @MainActor
    func trimsNames() async throws {
        let fixture = await JobsStoreFixture()
        let created = try await fixture.store.addProfile(
            NewProfile(name: "  Workshop  ", kind: .custom, energyKwh: 2, durationHours: 1))
        #expect(created.name == "Workshop")
    }

    @Test("A name over 120 characters throws synchronously and sends nothing")
    @MainActor
    func nameOver120Throws() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        let tooLong = String(repeating: "a", count: 121)
        #expect(throws: LoadProfileError.invalidProfile) {
            try store.editProfile(id: "dishwasher", edit: ProfileEdit(name: tooLong, energyKwh: 5, durationHours: 2))
        }
        try store.editProfile(id: "dishwasher", edit: ProfileEdit(
            name: String(repeating: "a", count: 120), energyKwh: 5, durationHours: 2))
        await store.waitUntilIdle()
        #expect(await fixture.transport.sentRequests.count == 1)
    }

    @Test("The name cap counts UTF-16 units, like the server")
    @MainActor
    func nameCapCountsUTF16Units() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        let emoji = String(repeating: "\u{1F600}", count: 61)
        #expect(throws: LoadProfileError.invalidProfile) {
            try store.editProfile(id: "dishwasher", edit: ProfileEdit(name: emoji, energyKwh: 5, durationHours: 2))
        }
        await #expect(throws: LoadProfileError.invalidProfile) {
            try await store.addProfile(NewProfile(name: emoji, kind: .custom, energyKwh: 2, durationHours: 1))
        }
        #expect(await fixture.transport.sentRequests.isEmpty)
    }

    @Test("Describes every profile failure in user-facing language")
    func describesProfileErrors() {
        let cases: [(LoadProfileError, String)] = [
            (.invalidProfile, "Enter a name, and energy and duration greater than zero. "
                + "Check the car charge settings too."),
            (.profileNotFound, "That load profile is no longer available. Close and reopen load profiles.")
        ]
        for (error, expected) in cases {
            #expect(error.errorDescription == expected)
            #expect(error.localizedDescription == expected)
        }
    }
}

/// A store over a fake server and a fresh, empty defaults suite.
@MainActor
struct JobsStoreFixture {
    let transport: FakeJobsTransport
    let defaults: UserDefaults
    let cache: SiteJobsCache
    let store: LoadProfileStore

    /// `cached` is written to the cache before the store reads it; `loaded` runs the first fetch.
    init(server: [SiteJob] = SiteJob.starters(), cached: [SiteJob]? = nil, loaded: Bool = true,
         siteID: String = "site-1", chargeSource: any CarChargeSource = ManualCarChargeSource(),
         now: @escaping @Sendable () -> Date = { Date() }) async {
        let suiteName = "LoadProfileStoreTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defaults.removePersistentDomain(forName: suiteName)
        cache = SiteJobsCache(userDefaults: defaults)
        if let cached { cache.save(cached, siteID: siteID, at: now()) }
        transport = FakeJobsTransport(jobs: server)
        store = LoadProfileStore(
            siteID: siteID, transport: transport, cache: cache, chargeSource: chargeSource, now: now)
        if loaded { await store.refresh() }
    }
}

/// A clock a test moves by hand.
final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current = Date(timeIntervalSince1970: 1_800_000_000)

    var now: Date {
        lock.lock()
        defer { lock.unlock() }
        return current
    }

    func advance(by seconds: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        current = current.addingTimeInterval(seconds)
    }
}
