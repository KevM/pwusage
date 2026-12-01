import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("Year files manifest is read from the site's days/years endpoint")
    func dayYearFilesManifestTransport() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            let json = """
            {"version":1,"timeZone":"America/Chicago","historyStart":"2023-11-28",
             "expiresAt":"2026-11-30T18:05:00.000Z",
             "years":[{"year":2024,"version":"v","sha256":"\(DayYearFileFixtures.sha256)","bytes":322,"days":2,
                       "url":"https://files.test/k?X-Amz-Expires=300"}]}
            """
            return (try Self.fillResponse(request, status: 200), Data(json.utf8))
        }
        let manifest = try await api.fetchDayYearFiles(siteID: "site 1")
        #expect(manifest.years.map(\.year) == [2024])
        #expect(manifest.historyStart == "2023-11-28")
        let request = try #require(recorded)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/api/site/site 1/days/years")
    }

    @Test("Year file downloads go through a session that never sends or keeps cookies")
    func dayYearFileSessionIsCookieless() {
        let configuration = PWUsageAPI.makeFileSessionConfiguration()
        #expect(configuration.httpCookieStorage == nil)
        #expect(configuration.httpShouldSetCookies == false)
        #expect(configuration.urlCache == nil)
        #expect(configuration.urlCredentialStorage == nil)
    }

    @Test("A year file download returns the bytes, and a failed one throws")
    func dayYearFileDownload() async throws {
        let configuration = PWUsageAPI.makeFileSessionConfiguration()
        configuration.protocolClasses = [StubURLProtocol.self]
        let fileSession = URLSession(configuration: configuration)
        defer { fileSession.invalidateAndCancel() }
        let api = PWUsageAPI(
            configuration: try AppConfiguration(apiOriginString: "https://pwusage.test", allowUnlistedHost: true),
            session: session, fileSession: fileSession)
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), DayYearFileFixtures.gzip)
        }
        let data = try await api.downloadDayYearFile(DayYearFileFixtures.entry())
        #expect(data == DayYearFileFixtures.gzip)
        #expect(recorded?.url?.host == "files.test")
        #expect(recorded?.value(forHTTPHeaderField: SharedWebSession.appVersionHeaderField) == nil)

        StubURLProtocol.requestHandler = { request in (try Self.fillResponse(request, status: 404), Data()) }
        await #expect(throws: PWUsageAPIError.self) { try await api.downloadDayYearFile(DayYearFileFixtures.entry()) }
    }
}
