import Foundation
@testable import PWUsageCore
import Testing

extension LoadProfileStoreTests {
    @Test("An older fetch that answers last can't replace a newer one's list")
    @MainActor
    func overlappingRefreshKeepsNewest() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        await fixture.transport.holdNextFetch()
        let older = Task { await store.refresh() }
        await fixture.transport.waitForFetches(2)
        var added = SiteJob.starters()[1]
        added.id = "added-on-web"
        added.sortOrder = 99
        added.isSelected = false
        await fixture.transport.setJobs(SiteJob.starters() + [added])
        await store.refresh()
        #expect(store.profile(id: "added-on-web") != nil)
        await fixture.transport.releaseHeldFetch()
        await older.value
        #expect(store.profile(id: "added-on-web") != nil)
        #expect(fixture.cache.load(siteID: "site-1")?.jobs.contains { $0.id == "added-on-web" } == true)
    }

    @Test("A write answered after the session ends doesn't save the Jobs again")
    @MainActor
    func invalidatedStoreDropsLateWriteReply() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.holdNextSend()
        try fixture.store.selectProfile(id: "washer")
        await fixture.transport.waitForSends(1)
        fixture.store.invalidate()
        fixture.cache.removeAll()
        await fixture.transport.releaseHeldSend()
        await fixture.store.waitUntilIdle()
        #expect(fixture.cache.load(siteID: "site-1") == nil)
    }

    @Test("A fetch answered after the session ends doesn't save the Jobs again")
    @MainActor
    func invalidatedStoreDropsLateFetch() async {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        await fixture.transport.holdNextFetch()
        let fetch = Task { await store.refresh() }
        await fixture.transport.waitForFetches(2)
        store.invalidate()
        fixture.cache.removeAll()
        await fixture.transport.releaseHeldFetch()
        await fetch.value
        #expect(fixture.cache.load(siteID: "site-1") == nil)
    }

    @Test("An awaited add still running when the session ends is cancelled, and later writes send nothing")
    @MainActor
    func invalidatedStoreCancelsAwaitedWrites() async throws {
        let fixture = await JobsStoreFixture()
        let store = fixture.store
        await fixture.transport.holdNextSend()
        let add = Task {
            try await store.addProfile(NewProfile(name: "Pool", kind: .custom, energyKwh: 4, durationHours: 2))
        }
        await fixture.transport.waitForSends(1)
        store.invalidate()
        await fixture.transport.releaseHeldSend()
        await #expect(throws: CancellationError.self) { try await add.value }
        try? store.selectProfile(id: "washer")
        await store.waitUntilIdle()
        #expect(await fixture.transport.sentRequests.count == 1)
    }
}
