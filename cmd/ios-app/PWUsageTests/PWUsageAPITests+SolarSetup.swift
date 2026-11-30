import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    static func fixtureData(_ name: String) throws -> Data {
        let url = try #require(Bundle(for: PWUsageAPITests.self).url(forResource: name, withExtension: "json"))
        return try Data(contentsOf: url)
    }

    static func serve(_ name: String, status: Int = 200, headers: [String: String] = [:]) {
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: status, headers: headers), try Self.fixtureData(name))
        }
    }

    @Test("Reading the solar system sends If-None-Match and treats 304 as not modified")
    func solarSystemFetchSendsIfNoneMatchAndHandles304() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 304, headers: ["ETag": "\"abc\""]), Data())
        }
        let result = try await api.fetchSolarSystem(siteID: "s1", etag: "\"abc\"", acknowledgingReveal: false)
        #expect(result == .notModified)
        let request = try #require(recorded)
        #expect(request.httpMethod == "GET")
        #expect(request.value(forHTTPHeaderField: "If-None-Match") == "\"abc\"")
        #expect(request.url?.absoluteString == "https://pwusage.test/api/site/s1/solar-system")
    }

    @Test("Acknowledging the reveal adds ackReveal=1")
    func solarSystemFetchAcknowledgesRevealWithQuery() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), try Self.fixtureData("server-solar-system"))
        }
        _ = try await api.fetchSolarSystem(siteID: "s1", etag: nil, acknowledgingReveal: true)
        let request = try #require(recorded)
        #expect(request.url?.absoluteString.hasSuffix("solar-system?ackReveal=1") == true)
        #expect(request.value(forHTTPHeaderField: "If-None-Match") == nil)
    }

    @Test("A 200 returns the decoded body, its raw bytes and the ETag")
    func solarSystemFetchReturnsBodyAndEtag() async throws {
        Self.serve("server-solar-system", headers: ["ETag": "W/\"v1\""])
        let result = try await api.fetchSolarSystem(siteID: "s1", etag: nil, acknowledgingReveal: false)
        guard case .body(let system, let data, let etag) = result else {
            Issue.record("Expected a body")
            return
        }
        #expect(etag == "W/\"v1\"")
        #expect(data == (try Self.fixtureData("server-solar-system")))
        #expect(system == (try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)))
    }

    @Test("Saving the location PUTs JSON without an Origin header")
    func solarSystemSaveLocationPutsJSON() async throws {
        var recorded: (URLRequest, Data)?
        StubURLProtocol.requestHandler = { request in
            recorded = (request, try Self.bodyData(from: request))
            return (try Self.fillResponse(request, status: 200), try Self.fixtureData("server-solar-system"))
        }
        let location = SolarHomeLocation(latitude: 30.25, longitude: -97.75, source: .device)
        let result = try await api.saveLocation(location, siteID: "s1")
        guard case .body = result else {
            Issue.record("Expected a body")
            return
        }
        let (request, body) = try #require(recorded)
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.path == "/api/site/s1/solar-layout/location")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(request.value(forHTTPHeaderField: "Origin") == nil)
        let sent = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(sent.keys) == ["latitude", "longitude", "source"])
        #expect(sent["latitude"] as? Double == 30.25)
    }

    @Test("Clearing the location DELETEs")
    func solarSystemClearLocationDeletes() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), try Self.fixtureData("server-solar-system"))
        }
        _ = try await api.clearLocation(siteID: "s1")
        #expect(recorded?.httpMethod == "DELETE")
        #expect(recorded?.url?.path == "/api/site/s1/solar-layout/location")
    }

    @Test("Saving the manual layout PUTs the layout itself")
    func solarSystemSaveManualLayoutPutsLayout() async throws {
        var recorded: (URLRequest, Data)?
        StubURLProtocol.requestHandler = { request in
            recorded = (request, try Self.bodyData(from: request))
            return (try Self.fillResponse(request, status: 200), try Self.fixtureData("server-solar-system"))
        }
        _ = try await api.saveManualLayout(ServerManualLayout(systems: []), siteID: "s1")
        let (request, body) = try #require(recorded)
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.path == "/api/site/s1/solar-layout/manual")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let sent = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(sent.keys) == ["systems"])
    }

    @Test("Clearing the manual layout DELETEs")
    func solarSystemClearManualLayoutDeletes() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), try Self.fixtureData("server-solar-system"))
        }
        _ = try await api.clearManualLayout(siteID: "s1")
        #expect(recorded?.httpMethod == "DELETE")
        #expect(recorded?.url?.path == "/api/site/s1/solar-layout/manual")
    }

    @Test("The import POSTs the upload and decodes what was applied and rejected")
    func solarSystemImportPostsUpload() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200, headers: ["ETag": "\"i1\""]),
                    try Self.fixtureData("server-solar-import"))
        }
        let upload = SolarSetupUpload(record: nil, calendar: .current)
        let imported = try await api.importSolarSetup(upload, siteID: "s1")
        let (result, data, etag) = (imported.result, imported.data, imported.etag)
        #expect(result.applied.location)
        #expect(!result.applied.manualLayout)
        #expect(result.rejected.manualLayout == "Include at most 10 systems.")
        #expect(etag == "\"i1\"")
        #expect(!data.isEmpty)
        #expect(recorded?.httpMethod == "POST")
        #expect(recorded?.url?.path == "/api/site/s1/solar-layout/import")
        #expect(recorded?.value(forHTTPHeaderField: "Content-Type") == "application/json")
    }

    @Test("A throttled nudge reads Retry-After")
    func solarSystemNudgeRateLimitedReadsRetryAfter() async throws {
        Self.serve("server-solar-system", status: 529, headers: ["Retry-After": "120"])
        #expect(try await api.nudgeOnboarding(siteID: "s1") == .rateLimited(retryAfter: 120))
    }

    @Test("A throttled nudge without Retry-After waits a minute")
    func solarSystemNudgeRateLimitedDefaultsToAMinute() async throws {
        Self.serve("server-solar-system", status: 529)
        #expect(try await api.nudgeOnboarding(siteID: "s1") == .rateLimited(retryAfter: 60))
    }

    @Test("An accepted nudge ignores the response body")
    func solarSystemNudgeAccepted() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), Data(#"{"ok":true}"#.utf8))
        }
        #expect(try await api.nudgeOnboarding(siteID: "s1") == .accepted)
        #expect(recorded?.url?.path == "/api/site/s1/onboarding/step")
        #expect(recorded?.httpMethod == "POST")
    }

    @Test("Restarting onboarding POSTs and returns the body")
    func solarSystemRestartOnboarding() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), try Self.fixtureData("server-solar-system"))
        }
        guard case .body(_, _, let etag) = try await api.restartOnboarding(siteID: "s1") else {
            Issue.record("Expected a body")
            return
        }
        #expect(etag == nil)
        #expect(recorded?.url?.path == "/api/site/s1/onboarding/restart")
        #expect(recorded?.httpMethod == "POST")
    }

    @Test("A 401 asks the user to sign in")
    func solarSystemUnauthorizedThrowsSignInRequired() async throws {
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 401), Data(#"{"error":"Unauthorized"}"#.utf8))
        }
        await #expect(throws: PWUsageAPIError.signInRequired) {
            try await api.fetchSolarSystem(siteID: "s1", etag: nil, acknowledgingReveal: false)
        }
    }

    @Test("An unreadable body is an invalid response")
    func solarSystemBadBodyIsInvalid() async throws {
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 200), Data("{}".utf8))
        }
        await #expect(throws: PWUsageAPIError.invalidResponse) {
            try await api.clearLocation(siteID: "s1")
        }
    }
}
