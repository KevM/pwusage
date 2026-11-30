import Foundation

/// One AI app or integration token, as `GET /api/oauth/grants` lists it (`UserOAuthGrantSummary`
/// in `cmd/next-app/src/lib/oauth/oauth-repo.ts`).
public struct MobileConnection: Decodable, Equatable, Identifiable, Sendable {
    public enum Kind: String, Decodable, Sendable {
        case app
        case token
    }

    public let id: String
    public let kind: Kind
    public let clientName: String
    public let createdAt: Date
    public let lastUsedAt: Date?
    public let siteCount: Int
    /// Host serving the app's details; nil for an app that registered itself, whose name is unverified.
    public let publisherHost: String?

    public init(
        id: String, kind: Kind, clientName: String, createdAt: Date, lastUsedAt: Date?, siteCount: Int,
        publisherHost: String?
    ) {
        self.id = id
        self.kind = kind
        self.clientName = clientName
        self.createdAt = createdAt
        self.lastUsedAt = lastUsedAt
        self.siteCount = siteCount
        self.publisherHost = publisherHost
    }
}

/// The body of `GET /api/oauth/grants`.
public struct MobileConnectionsResponse: Decodable, Sendable {
    public let grants: [MobileConnection]
}

/// The answer to `POST /api/oauth/grants`. The raw token is in this answer only.
public struct CreatedIntegrationToken: Decodable, Equatable, Sendable {
    public let grant: MobileConnection
    public let token: String

    public init(grant: MobileConnection, token: String) {
        self.grant = grant
        self.token = token
    }
}
