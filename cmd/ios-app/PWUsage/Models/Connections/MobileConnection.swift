import Foundation

/// The connections routes the web Connections page uses: AI apps and billing integration tokens
/// that can read a home's data, plus sign out everywhere.
protocol MobileConnectionsAPI: Sendable {
    /// The pwusage server, for the MCP address and the integration token example.
    var origin: URL { get }
    /// Every connection to the home, apps and integration tokens alike.
    func fetchConnections(siteID: String) async throws -> [MobileConnection]
    /// Creates a billing integration token. The raw token is in this answer only.
    func createIntegrationToken(siteID: String, name: String) async throws -> CreatedIntegrationToken
    /// Disconnects an app or revokes a token. One already gone counts as revoked.
    func revokeConnection(id: String) async throws
    /// Ends every session, disconnects every connected app and revokes every integration token.
    func signOutEverywhere() async throws
}

/// One AI app or integration token, as `GET /api/oauth/grants` lists it.
struct MobileConnection: Decodable, Equatable, Identifiable, Sendable {
    enum Kind: String, Decodable, Sendable {
        case app
        case token
    }

    let id: String
    let kind: Kind
    let clientName: String
    let createdAt: Date
    let lastUsedAt: Date?
    let siteCount: Int
    /// Host serving the app's details; nil for an app that registered itself, whose name is unverified.
    let publisherHost: String?
}

struct CreatedIntegrationToken: Decodable, Equatable, Sendable {
    let grant: MobileConnection
    let token: String
}
