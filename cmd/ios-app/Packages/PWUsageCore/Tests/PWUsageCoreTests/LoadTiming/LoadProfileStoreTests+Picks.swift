import Foundation
@testable import PWUsageCore
import Testing

/// The selected Job belongs to this phone: it is saved locally, never sent, and never taken from the server.
extension LoadProfileStoreTests {
    @Test("Selecting a job sends nothing and survives a new store on the same defaults")
    @MainActor
    func selectingSendsNothingAndPersists() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.selectProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.selectedProfileID == "washer")
        #expect(await fixture.transport.sentRequests.isEmpty)

        let reopened = LoadProfileStore(
            siteID: "site-1", transport: fixture.transport, cache: fixture.cache, picks: fixture.picks)
        #expect(reopened.selectedProfileID == "washer")
    }

    @Test("Selecting a job that does not exist throws and saves nothing")
    @MainActor
    func selectingUnknownJobThrows() async {
        let fixture = await JobsStoreFixture()
        #expect(throws: LoadProfileError.profileNotFound) { try fixture.store.selectProfile(id: "ghost") }
        #expect(fixture.picks.pick(siteID: "site-1") == nil)
        #expect(fixture.store.selectedProfileID == "car")
    }

    @Test("A server list that marks another job selected does not change the pick")
    @MainActor
    func serverSelectionIsIgnored() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.selectProfile(id: "washer")
        await fixture.transport.setJobs(try Self.jobs(marking: "dryer"))
        await fixture.store.refresh()
        #expect(fixture.store.selectedProfileID == "washer")
    }

    @Test("With no pick the first job is selected even when the server marks another")
    @MainActor
    func noPickSelectsFirstJob() async throws {
        let fixture = await JobsStoreFixture(server: try Self.jobs(marking: "dryer"))
        #expect(fixture.store.selectedProfileID == "car")
    }

    @Test("A pick whose job is gone falls back to the first job, and applies again if the job returns")
    @MainActor
    func missingPickFallsBackThenReturns() async throws {
        let fixture = await JobsStoreFixture()
        try fixture.store.selectProfile(id: "washer")
        await fixture.transport.setJobs(SiteJob.starters().filter { $0.id != "washer" })
        await fixture.store.refresh()
        #expect(fixture.store.selectedProfileID == "car")
        await fixture.transport.setJobs(SiteJob.starters())
        await fixture.store.refresh()
        #expect(fixture.store.selectedProfileID == "washer")
    }

    @Test("Two sites keep separate picks")
    @MainActor
    func sitesKeepSeparatePicks() async throws {
        let fixture = await JobsStoreFixture()
        let other = LoadProfileStore(
            siteID: "site-2", transport: FakeJobsTransport(jobs: SiteJob.starters()), cache: fixture.cache,
            picks: fixture.picks)
        await other.refresh()
        try fixture.store.selectProfile(id: "washer")
        try other.selectProfile(id: "dryer")
        #expect(fixture.store.selectedProfileID == "washer")
        #expect(other.selectedProfileID == "dryer")
    }

    /// The starters as the server sends them today, with the old selection flag on `id`.
    private static func jobs(marking id: String) throws -> [SiteJob] {
        let marked = try SiteJob.starters().map { job -> [String: Any] in
            var object = try #require(
                JSONSerialization.jsonObject(with: JSONEncoder().encode(job)) as? [String: Any])
            object["isSelected"] = job.id == id
            object["isLastEv"] = job.id == id
            return object
        }
        return try JSONDecoder().decode([SiteJob].self, from: JSONSerialization.data(withJSONObject: marked))
    }
}
