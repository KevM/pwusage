import Foundation
@testable import PWUsageCore
import Testing

extension LoadProfileStoreTests {
    @Test("A write that can't reach the server marks the list as the saved copy")
    @MainActor
    func unreachableWriteShowsSavedCopy() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.failNextSends(with: URLError(.notConnectedToInternet))
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.loadState == .showingCached)
    }

    @Test("An awaited add that can't reach the server marks the list as the saved copy")
    @MainActor
    func unreachableAddShowsSavedCopy() async {
        let fixture = await JobsStoreFixture()
        await fixture.transport.failNextSends(with: URLError(.notConnectedToInternet))
        await #expect(throws: URLError.self) {
            try await fixture.store.addProfile(NewProfile(name: "Pool", kind: .custom, energyKwh: 4, durationHours: 2))
        }
        #expect(fixture.store.loadState == .showingCached)
    }

    @Test("A write the server refuses leaves the list marked as current")
    @MainActor
    func refusedWriteStaysLoaded() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.failNextSends(with: PWUsageAPIError.requestRejected(statusCode: 400, message: "No"))
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.loadState == .loaded)
    }

    @Test("The next write that lands clears the saved-copy mark")
    @MainActor
    func landedWriteClearsSavedCopy() async throws {
        let fixture = await JobsStoreFixture()
        await fixture.transport.failNextSends(with: URLError(.notConnectedToInternet))
        try fixture.store.deleteProfile(id: "washer")
        await fixture.store.waitUntilIdle()
        try fixture.store.deleteProfile(id: "dryer")
        await fixture.store.waitUntilIdle()
        #expect(fixture.store.loadState == .loaded)
    }
}
