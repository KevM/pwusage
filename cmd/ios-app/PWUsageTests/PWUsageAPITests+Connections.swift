import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    private static let grantJSON = """
    {"id":"g-1","kind":"token","clientId":"c","clientName":"Home Assistant","clientUri":null,
     "scopes":["billing:read"],"createdAt":"2026-11-01T12:00:00.000Z","lastUsedAt":null,
     "maxExpiresAt":null,"siteCount":1,"publisherHost":null}
    """

    @Test("Connections come from the grants route for the home")
    func fetchConnections() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), Data(#"{"grants":[\#(Self.grantJSON)]}"#.utf8))
        }
        let connections = try await api.fetchConnections(siteID: "site-1")
        #expect(connections.map(\.id) == ["g-1"])
        #expect(connections.first?.kind == .token)
        #expect(connections.first?.lastUsedAt == nil)
        #expect(recorded?.httpMethod == "GET")
        #expect(recorded?.url?.path == "/api/oauth/grants")
        let query = URLComponents(url: try #require(recorded?.url), resolvingAgainstBaseURL: false)?.queryItems
        #expect(query == [URLQueryItem(name: "siteId", value: "site-1")])
    }

    @Test("Creating a token posts the home and name, and returns the token once")
    func createIntegrationToken() async throws {
        var recorded: (request: URLRequest, body: Data)?
        StubURLProtocol.requestHandler = { request in
            recorded = (request, try Self.bodyData(from: request))
            let json = #"{"grant":\#(Self.grantJSON),"token":"pwu_int_secret"}"#
            return (try Self.fillResponse(request, status: 201), Data(json.utf8))
        }
        let created = try await api.createIntegrationToken(siteID: "site-1", name: "Home Assistant")
        #expect(created.token == "pwu_int_secret")
        #expect(created.grant.clientName == "Home Assistant")
        #expect(recorded?.request.httpMethod == "POST")
        #expect(recorded?.request.url?.path == "/api/oauth/grants")
        let body = try JSONSerialization.jsonObject(with: try #require(recorded?.body)) as? [String: String]
        #expect(body == ["siteId": "site-1", "name": "Home Assistant"])
    }

    @Test("A refused token carries the server's message")
    func createIntegrationTokenRefused() async throws {
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 409), Data(#"{"error":"Revoke one first."}"#.utf8))
        }
        await #expect(throws: PWUsageAPIError.requestRejected(statusCode: 409, message: "Revoke one first.")) {
            _ = try await api.createIntegrationToken(siteID: "s", name: "n")
        }
    }

    @Test("Revoking deletes the grant, and one already gone counts as revoked")
    func revokeConnection() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 404), Data(#"{"error":"Grant not found"}"#.utf8))
        }
        try await api.revokeConnection(id: "g-1")
        #expect(recorded?.httpMethod == "DELETE")
        #expect(recorded?.url?.path == "/api/oauth/grants/g-1")

        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 403), Data(#"{"error":"Forbidden"}"#.utf8))
        }
        await #expect(throws: PWUsageAPIError.self) { try await api.revokeConnection(id: "g-1") }
    }

    @Test("Sign out everywhere posts to its route")
    func signOutEverywhere() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), Data(#"{"ok":true}"#.utf8))
        }
        try await api.signOutEverywhere()
        #expect(recorded?.httpMethod == "POST")
        #expect(recorded?.url?.path == "/api/auth/sign-out-everywhere")
    }
}
