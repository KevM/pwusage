import Foundation
import PWUsageCore

extension PWUsageAPI {
    func fetchConnections(siteID: String) async throws -> [MobileConnection] {
        guard !siteID.isEmpty else { throw PWUsageAPIError.invalidResponse }
        let data = try await request(url: makeURL(path: "/api/oauth/grants", siteID: siteID))
        do {
            return try MobileContractDecoder.make().decode(ConnectionsResponse.self, from: data).grants
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func createIntegrationToken(siteID: String, name: String) async throws -> CreatedIntegrationToken {
        var request = URLRequest(url: try makeURL(path: "/api/oauth/grants"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(TokenRequest(siteId: siteID, name: name))
        let data = try await perform(request)
        do {
            return try MobileContractDecoder.make().decode(CreatedIntegrationToken.self, from: data)
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func revokeConnection(id: String) async throws {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/%?#"))
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: allowed), !id.isEmpty else {
            throw PWUsageAPIError.invalidResponse
        }
        var request = URLRequest(url: try makeURL(path: "/api/oauth/grants/\(encoded)"))
        request.httpMethod = "DELETE"
        let (data, http) = try await send(request)
        // Already gone: the same outcome the person asked for.
        if http.statusCode == 404 { return }
        _ = try check(http, data: data)
    }

    func signOutEverywhere() async throws {
        var request = URLRequest(url: try makeURL(path: "/api/auth/sign-out-everywhere"))
        request.httpMethod = "POST"
        _ = try await perform(request)
    }
}

private struct ConnectionsResponse: Decodable { let grants: [MobileConnection] }
private struct TokenRequest: Encodable { let siteId: String; let name: String }
