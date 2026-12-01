import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    static func fillResponse(
        _ request: URLRequest, status: Int, headers: [String: String] = [:]
    ) throws -> HTTPURLResponse {
        let url = try #require(request.url)
        return try #require(HTTPURLResponse(
            url: url, statusCode: status, httpVersion: nil,
            headerFields: ["Content-Type": "application/json"].merging(headers) { $1 }))
    }

    static let fillDayJSON = """
    {"day":"2026-10-24","dayStart":"2026-10-24T00:00:00.000Z","status":"complete",
     "fetchedAt":"2026-10-27T12:00:00.000Z","solarWh":[5\(String(repeating: ",null", count: 287))],
     "loadWh":[null\(String(repeating: ",null", count: 287))],
     "gridWh":[null\(String(repeating: ",null", count: 287))],
     "batteryWh":[null\(String(repeating: ",null", count: 287))],
     "batterySoc":[null\(String(repeating: ",null", count: 287))]}
    """

    @Test("Site days fill posts the slice to /api/site/{id}/days without siteId in body")
    func siteDaysFillTransport() async throws {
        var recorded: (URLRequest, Data)?
        StubURLProtocol.requestHandler = { request in
            recorded = (request, try Self.bodyData(from: request))
            let json = """
            {"version":1,"timeZone":"UTC","status":"partial","historyStart":"2024-03-10",
             "days":[\(Self.fillDayJSON)]}
            """
            return (try Self.fillResponse(request, status: 200), Data(json.utf8))
        }
        let fill = try await api.fillSiteDays(siteID: "site-1", from: "2026-10-24", days: 3)
        #expect(fill.status == .partial)
        #expect(fill.historyStart == "2024-03-10")
        #expect(fill.timeZone.secondsFromGMT() == 0)
        #expect(fill.days.map(\.day) == ["2026-10-24"])
        #expect(fill.days.first?.solarWh.first == 5)

        let (request, body) = try #require(recorded)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/api/site/site-1/days")
        let sent = try JSONSerialization.jsonObject(with: body) as? [String: Any]
        #expect(sent?["siteId"] == nil)
        #expect(sent?["from"] as? String == "2026-10-24")
        #expect(sent?["days"] as? Int == 3)
    }

    @Test("Site days read requests the site's days endpoint without a siteId query")
    func siteDaysReadUsesDaysEndpoint() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            let json = #"{"version":1,"timeZone":"UTC","days":[],"nextFrom":null}"#
            return (try Self.fillResponse(request, status: 200), Data(json.utf8))
        }
        _ = try await api.fetchSiteDays(siteID: "s 1", from: "2026-11-01", changedSince: nil)
        let url = try #require(recorded?.url)
        #expect(url.path == "/api/site/s 1/days")
        #expect(url.absoluteString.contains("/api/site/s%201/days?"))
        let items = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(items == [URLQueryItem(name: "from", value: "2026-11-01")])
    }

    @Test("A Tesla throttle keeps the server's retry deadline and whether it was a fallback")
    func siteDaysFillThrottle() async throws {
        StubURLProtocol.requestHandler = { request in
            let body = """
            {"error":"Tesla is limiting requests","code":"TESLA_RATE_LIMITED",
             "retryAt":"2026-10-27T19:30:00.000Z","retryAfterSource":"fallback"}
            """
            return (try Self.fillResponse(request, status: 529, headers: ["Retry-After": "3600"]), Data(body.utf8))
        }
        let retryAt = try #require(ISO8601DateFormatter().date(from: "2026-10-27T19:30:00Z"))
        await #expect(throws: SiteDaysFillError.rateLimited(retryAt: retryAt, isFallback: true)) {
            try await api.fillSiteDays(siteID: "site-1", from: "2026-10-24", days: 3)
        }
    }

    @Test("A throttle without a readable body falls back to Retry-After")
    func siteDaysFillThrottleHeaderOnly() async throws {
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 529, headers: ["Retry-After": "120"]), Data())
        }
        let before = Date()
        do {
            _ = try await api.fillSiteDays(siteID: "site-1", from: "2026-10-24", days: 3)
            Issue.record("Expected a throttle")
        } catch SiteDaysFillError.rateLimited(let retryAt, let isFallback) {
            #expect(!isFallback)
            #expect(retryAt.timeIntervalSince(before) >= 119)
            #expect(retryAt.timeIntervalSince(before) <= 125)
        }
    }

    @Test("A throttle with no deadline at all waits the documented fallback")
    func siteDaysFillThrottleNoDeadline() async throws {
        StubURLProtocol.requestHandler = { request in (try Self.fillResponse(request, status: 529), Data()) }
        let before = Date()
        do {
            _ = try await api.fillSiteDays(siteID: "site-1", from: "2026-10-24", days: 3)
            Issue.record("Expected a throttle")
        } catch SiteDaysFillError.rateLimited(let retryAt, let isFallback) {
            #expect(isFallback)
            #expect(retryAt.timeIntervalSince(before) >= 59)
        }
    }

    @Test("A Tesla token backoff and a reconnect are distinct fill errors")
    func siteDaysFillTeslaStates() async throws {
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 503, headers: ["Retry-After": "120"]),
             Data(#"{"code":"TESLA_REFRESH_BACKOFF","error":"Tesla is temporarily unavailable."}"#.utf8))
        }
        do {
            _ = try await api.fillSiteDays(siteID: "site-1", from: "2026-10-24", days: 3)
            Issue.record("Expected a backoff")
        } catch SiteDaysFillError.teslaUnavailable(let retryAt) {
            #expect(retryAt.timeIntervalSinceNow > 100)
        }

        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 409), Data(#"{"code":"TESLA_CONNECTION_REQUIRED"}"#.utf8))
        }
        await #expect(throws: SiteDaysFillError.teslaReconnectRequired) {
            try await api.fillSiteDays(siteID: "site-1", from: "2026-10-24", days: 3)
        }

        StubURLProtocol.requestHandler = { request in (try Self.fillResponse(request, status: 500), Data()) }
        await #expect(throws: PWUsageAPIError.recoverableServerError(statusCode: 500)) {
            try await api.fillSiteDays(siteID: "site-1", from: "2026-10-24", days: 3)
        }
    }
}
