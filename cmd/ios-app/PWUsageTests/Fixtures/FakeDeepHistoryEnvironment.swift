import Foundation
@testable import PWUsage
import PWUsageCore

@MainActor
final class FakeDeepHistoryEnvironment: SiteDeepHistoryEnvironment {
    enum Answer {
        case fill(SiteDaysFill.Status)
        case failure(any Error)
    }

    var timeZone: TimeZone? = TimeZone(identifier: "America/Chicago")
    var historyStart = "2020-01-01"
    var answers: [Answer] = []
    var defaultAnswer: Answer = .fill(.complete)
    var requests: [(from: String, days: Int)] = []
    /// Fills after this many are cancelled without being recorded, so a run ends there.
    var limit: Int?
    /// Holds each fill open this long (cancellable), as a slow server import would.
    var fillDelay: Duration?
    var stored: [[String]] = []
    /// The server's solar setup the walk starts from.
    var server: ServerSolarSystem?
    var onFill: (() -> Void)?
    /// What the server's year files cover; none by default.
    var coverage = SiteDayYearCoverage.none
    private(set) var coverageRequests = 0

    func fill(siteID _: String, from: String, days: Int) async throws -> SiteDaysFill {
        if let limit, requests.count >= limit { throw CancellationError() }
        requests.append((from, days))
        onFill?()
        if let fillDelay { try await Task.sleep(for: fillDelay) }
        let answer = answers.isEmpty ? defaultAnswer : answers.removeFirst()
        switch answer {
        case .failure(let error): throw error
        case .fill(let status):
            let zone = timeZone ?? .gmt
            let list = (0 ..< days)
                .compactMap { SiteLocalDays.adding($0, to: from, timeZone: zone) }
                .filter { $0 >= historyStart }
            return SiteDaysFill(
                timeZone: zone, status: status, historyStart: historyStart,
                days: list.map { day in
                    SiteDayRecord(day: day, dayStart: .distantPast, status: .complete, fetchedAt: nil,
                                  solarWh: [])
                })
        }
    }

    func storeDays(_ fill: SiteDaysFill, scope _: SolarForecastSiteScope) async throws {
        stored.append(fill.days.map(\.day))
    }

    func siteTimeZone(scope _: SolarForecastSiteScope) async -> TimeZone? { timeZone }

    func yearFileCoverage(scope _: SolarForecastSiteScope) async -> SiteDayYearCoverage {
        coverageRequests += 1
        return coverage
    }

    func serverSystem(scope _: SolarForecastSiteScope) async -> ServerSolarSystem? { server }

    /// A server body whose onboarding reached `oldestChecked` and knows `historyStart`.
    static func server(oldestChecked: String, historyStart: String?) throws -> ServerSolarSystem {
        let start = historyStart.map { "\"\($0)\"" } ?? "null"
        let body = """
        {"onboarding":{"status":"finished","pauseReason":null,"finishReason":"reached_one_year",
          "oldestChecked":"\(oldestChecked)","historyStart":\(start)},
         "solarLayout":null,"storedHistory":null,
         "presentation":{"phase":"foundFinal","downloadedDays":0,"producingDays":0,"clearDays":0,"days":[],
          "isOnboardingActive":false,"revealOwed":false,"hasManualLayout":false}}
        """
        return try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: Data(body.utf8))
    }
}
