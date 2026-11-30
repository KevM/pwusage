import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Solar history sync")
@MainActor
struct SolarHistorySyncTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site")
    private let now = Date(timeIntervalSince1970: 1_000_000)

    private func store() -> SolarHistoryStore {
        SolarHistoryStore(directory: FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true))
    }

    private func page() -> SiteDaysResponse {
        let day = SiteDayRecord(day: "2026-10-31", dayStart: now, status: .complete,
                                fetchedAt: now, solarWh: Array(repeating: 0, count: 288))
        return SiteDaysResponse(timeZone: .gmt, days: [day], nextFrom: nil)
    }

    @Test("A second sync for the same site joins the one running")
    func concurrentSyncsJoin() async {
        let api = HistoryAPI(responses: [page(), page()])
        let sync = SolarHistorySync(history: store(), api: api, now: { now })
        async let first = sync.sync(scope: scope)
        async let second = sync.sync(scope: scope)
        let (one, two) = await (first, second)
        #expect(one != nil)
        #expect(one == two)
        #expect(await api.requests.count == 1)
    }
}
