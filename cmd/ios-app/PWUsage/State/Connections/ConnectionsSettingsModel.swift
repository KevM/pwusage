import Foundation
import Observation
import PWUsageCore

/// Settings > Connections: the home's AI apps and billing integration tokens, as the web Connections
/// page shows them. A new token's value lives only here, in memory, and only until it is revoked or
/// the screen goes away.
@MainActor
@Observable
final class ConnectionsSettingsModel {
    enum Connections: Equatable {
        case loading
        case loaded([MobileConnection])
        case failed
    }

    /// A token just created, shown once so it can be copied.
    struct CreatedToken: Equatable {
        let id: String
        let value: String
    }

    private(set) var connections = Connections.loading
    var tokenName = ""
    private(set) var createdToken: CreatedToken?
    private(set) var errorMessage: String?
    private(set) var isCreating = false
    private(set) var isSigningOutEverywhere = false
    /// The connection being revoked, so only its button waits.
    private(set) var revokingID: String?
    /// Counts creates and revokes, so a refresh that read the list before one lands is dropped
    /// rather than putting back a revoked connection or hiding a new token.
    private var mutationCount = 0

    let origin: URL
    private let siteID: String
    private let api: any MobileConnectionsAPI

    init(siteID: String, api: any MobileConnectionsAPI) {
        self.siteID = siteID
        self.api = api
        origin = api.origin
    }

    var apps: [MobileConnection] { loaded.filter { $0.kind == .app } }
    var tokens: [MobileConnection] { loaded.filter { $0.kind == .token } }

    var canCreateToken: Bool {
        guard case .loaded = connections else { return false }
        return !isCreating && !tokenName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var loaded: [MobileConnection] {
        guard case .loaded(let connections) = connections else { return [] }
        return connections
    }

    /// A failure keeps the list already shown; only a first load can fail.
    func load() async {
        let startedAfter = mutationCount
        do {
            let fetched = try await api.fetchConnections(siteID: siteID)
            guard mutationCount == startedAfter else { return }
            connections = .loaded(fetched)
        } catch {
            guard !Task.isCancelled, case .loading = connections else { return }
            connections = .failed
        }
    }

    func createToken() async {
        guard canCreateToken else { return }
        isCreating = true
        errorMessage = nil
        defer { isCreating = false }
        do {
            let created = try await api.createIntegrationToken(
                siteID: siteID, name: tokenName.trimmingCharacters(in: .whitespacesAndNewlines))
            mutationCount += 1
            // A refresh that finished while this create was in flight may already list it.
            connections = .loaded([created.grant] + loaded.filter { $0.id != created.grant.id })
            createdToken = CreatedToken(id: created.grant.id, value: created.token)
            tokenName = ""
        } catch {
            errorMessage = Self.message(for: error, fallback: "Couldn’t create the integration token.")
        }
    }

    func revoke(_ connection: MobileConnection) async {
        guard revokingID == nil else { return }
        revokingID = connection.id
        errorMessage = nil
        defer { revokingID = nil }
        do {
            try await api.revokeConnection(id: connection.id)
            mutationCount += 1
            connections = .loaded(loaded.filter { $0.id != connection.id })
            if createdToken?.id == connection.id { createdToken = nil }
        } catch {
            errorMessage = "Couldn’t revoke this connection."
        }
    }

    /// True when the server signed every session out, so the app should sign out here too.
    func signOutEverywhere() async -> Bool {
        guard !isSigningOutEverywhere else { return false }
        isSigningOutEverywhere = true
        errorMessage = nil
        defer { isSigningOutEverywhere = false }
        do {
            try await api.signOutEverywhere()
            createdToken = nil
            return true
        } catch {
            errorMessage = "Couldn’t sign out everywhere. Try again."
            return false
        }
    }

    /// The server's own words for a refused request (a name too long, too many tokens), else `fallback`.
    private static func message(for error: any Error, fallback: String) -> String {
        if case .requestRejected(_, let message?) = error as? PWUsageAPIError { return message }
        return fallback
    }
}
