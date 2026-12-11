import Foundation
@testable import PWUsageCore
import Testing

extension LoadProfileStoreTests {
    @Test("A refused write rolls back and reports the server's message")
    @MainActor
    func failedWriteRollsBackAndReports() async throws {
        let fixture = await JobsStoreFixture()
        let message = "Job name must be 1 to 120 characters."
        await fixture.transport.failNextSends(
            with: PWUsageAPIError.requestRejected(statusCode: 400, message: message))
        try fixture.store.deleteProfile(id: "washer")
        #expect(fixture.store.profile(id: "washer") == nil)
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.profile(id: "washer") != nil)
        #expect(fixture.store.lastError == message)
    }

    @Test("An offline write gets the generic message")
    @MainActor
    func offlineWriteUsesGenericMessage() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.failNextSends(with: URLError(.notConnectedToInternet))
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.lastError == "Couldn't save. Check your connection and try again.")
        #expect(fixture.store.profile(id: "washer") != nil)
    }

    @Test("A rejection with no message gets the generic message")
    @MainActor
    func rejectionWithoutMessageUsesGenericMessage() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.failNextSends(with: PWUsageAPIError.requestRejected(statusCode: 400, message: nil))
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.lastError == LoadProfileStore.saveFailureMessage)
    }

    @Test("Signing in again is reported like any other failure")
    @MainActor
    func signInRequiredIsReported() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.failNextSends(with: PWUsageAPIError.signInRequired)
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.lastError == PWUsageAPIError.signInRequired.errorDescription)
        #expect(fixture.store.profile(id: "washer") != nil)
    }

    @Test("A cancelled write rolls back without reporting an error")
    @MainActor
    func cancelledWriteRollsBackSilently() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.failNextSends(with: CancellationError())
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.profile(id: "washer") != nil)
        #expect(fixture.store.lastError == nil)
    }

    @Test("A 404 refetches the list once")
    @MainActor
    func notFoundTriggersRefetch() async throws {
        let fixture = await JobsStoreFixture()
        #expect(await fixture.transport.fetchCount == 1)
        await fixture.transport.failNextSends(with: PWUsageAPIError.requestRejected(statusCode: 404, message: nil))
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        #expect(await fixture.transport.fetchCount == 2)
    }

    @Test("A reorder the server rejects as stale refetches the list once")
    @MainActor
    func rejectedReorderTriggersRefetch() async throws {
        let fixture = await JobsStoreFixture()
        #expect(await fixture.transport.fetchCount == 1)
        await fixture.transport.failNextSends(
            with: PWUsageAPIError.requestRejected(
                statusCode: 400, message: "Ordered job ids must match existing jobs."))
        fixture.store.moveProfiles(fromOffsets: IndexSet(integer: 0), toOffset: 3)
        await fixture.store.waitUntilIdle()
        #expect(await fixture.transport.fetchCount == 2)
    }

    @Test("A refused first create leaves the screen loading no longer")
    @MainActor
    func discardedFirstLoadRefetches() async throws {
        let fixture = await JobsStoreFixture(loaded: false)
        let store = fixture.store
        #expect(store.loadState == .loading)
        await fixture.transport.holdNextFetch()
        let fetch = Task { await store.refresh() }
        await fixture.transport.waitForFetches(1)
        await fixture.transport.failNextSends(with: PWUsageAPIError.requestRejected(statusCode: 400, message: "No."))
        _ = try? await store.addProfile(NewProfile(name: "Oven", kind: .custom, energyKwh: 3, durationHours: 1))
        await fixture.transport.releaseHeldFetch()
        await fetch.value
        #expect(store.loadState == .loaded)
        #expect(store.profiles.count == 6)
    }

    @Test("Rapid quick edits send the first and the latest only")
    @MainActor
    func rapidQuickEditsSendLatestOnly() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.holdNextSend()
        try fixture.store.updateCarCharge(id: "car", current: 25, target: nil)
        await fixture.transport.waitForSends(1)
        try fixture.store.updateCarCharge(id: "car", current: 30, target: nil)
        try fixture.store.updateCarCharge(id: "car", current: 35, target: nil)
        await fixture.transport.releaseHeldSend()
        await fixture.store.waitUntilIdle()

        #expect(await fixture.transport.sentRequests == [
            .quickEditCharge(id: "car", current: 25, target: nil),
            .quickEditCharge(id: "car", current: 35, target: nil)
        ])
        #expect(fixture.store.profile(id: "car")?.carSettings?.initialStateOfCharge == 35)
    }

    @Test("Removing every site's cache clears the Jobs of all sites and nothing else")
    func removeAllClearsEverySite() throws {
        let suiteName = "LoadProfileStoreTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        let cache = SiteJobsCache(userDefaults: defaults)
        cache.save(SiteJob.starters(), siteID: "a", at: Date())
        cache.save(SiteJob.starters(), siteID: "b", at: Date())
        defaults.set("keep", forKey: "other.key")
        cache.removeAll()
        #expect(cache.load(siteID: "a") == nil)
        #expect(cache.load(siteID: "b") == nil)
        #expect(defaults.string(forKey: "other.key") == "keep")
    }

    @Test("A late reply does not undo a newer tap")
    @MainActor
    func lateReplyKeepsNewerTap() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.holdNextSend()
        try fixture.store.deleteProfile(id: "washer")
        await fixture.transport.waitForSends(1)
        try fixture.store.deleteProfile(id: "dryer")
        await fixture.transport.releaseHeldSend()
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.profile(id: "washer") == nil)
        #expect(fixture.store.profile(id: "dryer") == nil)
        #expect(await fixture.transport.jobs.map(\.id) == ["car", "dishwasher", "washer-dryer-combo", "custom-example"])
    }

    @Test("A write's answer updates the cache")
    @MainActor
    func writeResponseUpdatesCache() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        let cached = try #require(fixture.cache.load(siteID: "site-1"))
        #expect(SiteJobsSnapshot(jobs: cached.jobs).profiles.contains { $0.id == "washer" } == false)
    }

    @Test("A fetch is cached too")
    @MainActor
    func fetchUpdatesCache() async throws {
        let fixture = await JobsStoreFixture()
        let cached = try #require(fixture.cache.load(siteID: "site-1"))
        #expect(cached.jobs == SiteJob.starters())
    }

    @Test("Each site has its own store and cache")
    @MainActor
    func eachSiteHasItsOwnStoreAndCache() async throws {
        let suiteName = "LoadProfileStoreTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        let cache = SiteJobsCache(userDefaults: defaults)
        let storeA = LoadProfileStore(
            siteID: "a", transport: FakeJobsTransport(jobs: SiteJob.starters()), cache: cache,
            picks: JobPickStore(userDefaults: defaults))
        let storeB = LoadProfileStore(
            siteID: "b", transport: FakeJobsTransport(jobs: SiteJob.starters()), cache: cache,
            picks: JobPickStore(userDefaults: defaults))
        await storeB.refresh()
        let before = defaults.data(forKey: SiteJobsCache.key(siteID: "b"))

        await storeA.refresh()
        try storeA.deleteProfile(id: "car")
        await storeA.waitUntilIdle()

        #expect(defaults.data(forKey: SiteJobsCache.key(siteID: "b")) == before)
        #expect(cache.load(siteID: "a")?.jobs.contains { $0.id == "car" } == false)
        #expect(storeB.profile(id: "car") != nil)
        #expect(SiteJobsCache.key(siteID: "a") == "pwusage.jobsCache.v1.a")
    }

    @Test("A refused create throws the transport error and leaves the list alone")
    @MainActor
    func failedCreateThrows() async {
        let fixture = await JobsStoreFixture()
        let rejection = PWUsageAPIError.requestRejected(statusCode: 400, message: "Nope.")
        await fixture.transport.failNextSends(with: rejection)
        await #expect(throws: rejection) {
            try await fixture.store.addProfile(
                NewProfile(name: "Oven", kind: .custom, energyKwh: 3, durationHours: 1))
        }
        #expect(fixture.store.profiles.count == 6)
        #expect(fixture.store.lastError == nil)
    }

    @Test("A create waits behind pending edits")
    @MainActor
    func createStaysOrderedBehindEdits() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.deleteProfile(id: "washer")
        try await fixture.store.addProfile(NewProfile(name: "Oven", kind: .custom, energyKwh: 3, durationHours: 1))
        let sent = await fixture.transport.sentRequests
        #expect(sent.count == 2)
        #expect(sent.first == .delete(id: "washer"))
    }

    @Test("A fetch that started before a write does not overwrite it")
    @MainActor
    func staleFetchIsDiscarded() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        await fixture.transport.holdNextFetch()
        let fetch = Task { await store.refresh() }
        await fixture.transport.waitForFetches(2)
        try store.deleteProfile(id: "washer")
        await store.waitUntilIdle()
        await fixture.transport.releaseHeldFetch()
        await fetch.value
        #expect(store.profile(id: "washer") == nil)
        #expect(fixture.cache.load(siteID: "site-1")?.jobs.contains { $0.id == "washer" } == false)
    }
}
