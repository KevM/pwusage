import Foundation
@testable import PWUsageCore
import Testing

@Suite("Where the older-history walk starts")
struct SiteDeepHistoryStartTests {
    private let zone = TimeZone(identifier: "America/Los_Angeles") ?? .gmt

    private func system(oldestChecked: String?, historyStart: String?) throws -> ServerSolarSystem {
        var onboarding = "null"
        if let oldestChecked {
            let start = historyStart.map { "\"\($0)\"" } ?? "null"
            onboarding = """
            {"status":"finished","pauseReason":null,"finishReason":"reached_one_year",
             "oldestChecked":"\(oldestChecked)","historyStart":\(start)}
            """
        }
        let body = """
        {"onboarding":\(onboarding),"solarLayout":null,
         "storedHistory":{"storedDays":365,"earliestDay":"2025-11-30","latestDay":"2026-11-29"},
         "presentation":{"phase":"foundFinal","downloadedDays":365,"producingDays":360,"clearDays":90,
          "days":[],"isOnboardingActive":false,"revealOwed":false,"hasManualLayout":false}}
        """
        return try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: Data(body.utf8))
    }

    @Test("Without a server body the walk starts below the year the phone already syncs")
    func startsBelowSyncedYear() {
        let start = SiteDeepHistoryStart(server: nil, today: "2026-11-30", syncedDays: 365, timeZone: zone)
        #expect(start == SiteDeepHistoryStart(oldestChecked: "2025-11-30", historyStart: nil))
    }

    @Test("A server still onboarding the year does not pull the walk into it")
    func ignoresServerStillInsideYear() throws {
        let server = try system(oldestChecked: "2026-10-29", historyStart: "2023-11-28")
        let start = SiteDeepHistoryStart(server: server, today: "2026-11-30", syncedDays: 365, timeZone: zone)
        #expect(start == SiteDeepHistoryStart(oldestChecked: "2025-11-30", historyStart: "2023-11-28"))
    }

    @Test("A server that checked further back still starts the walk at the phone's synced year")
    func ignoresServerFurtherBack() throws {
        // Days the server checked beyond the year are on the server, not on this phone.
        let server = try system(oldestChecked: "2025-06-01", historyStart: "2023-11-28")
        let start = SiteDeepHistoryStart(server: server, today: "2026-11-30", syncedDays: 365, timeZone: zone)
        #expect(start == SiteDeepHistoryStart(oldestChecked: "2025-11-30", historyStart: "2023-11-28"))
    }

    @Test("History that starts inside the synced year leaves nothing older to walk")
    func historyStartInsideYear() throws {
        let server = try system(oldestChecked: "2026-03-01", historyStart: "2026-03-01")
        let start = SiteDeepHistoryStart(server: server, today: "2026-11-30", syncedDays: 365, timeZone: zone)
        #expect(start.isComplete)
    }

    @Test("Without onboarding the server's history start is unknown")
    func noOnboarding() throws {
        let server = try system(oldestChecked: nil, historyStart: nil)
        let start = SiteDeepHistoryStart(server: server, today: "2026-11-30", syncedDays: 365, timeZone: zone)
        #expect(start == SiteDeepHistoryStart(oldestChecked: "2025-11-30", historyStart: nil))
        #expect(!start.isComplete)
    }
}
