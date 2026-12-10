import Foundation
import PWUsageCore

/// The Connections screen's copy, matching the web Connections page.
enum ConnectionsPresentation {
    static var title: String {
        String(localized: "connections.title", defaultValue: "Connections")
    }

    static let billingEndpointPath = "/api/integrations/v1/billing"

    /// The address people add to an AI app.
    static func mcpServerURL(origin: URL) -> URL {
        origin.appending(path: "api/mcp")
    }

    static func setupStepsURL(origin: URL) -> URL {
        origin.appending(path: "mcp")
    }

    static func billingEndpoint(origin: URL) -> URL {
        origin.appending(path: String(billingEndpointPath.dropFirst()))
    }

    static func curlExample(origin: URL) -> String {
        #"curl --include --header "Authorization: Bearer $PWUSAGE_TOKEN" ""#
            + billingEndpoint(origin: origin).absoluteString + #"""#
    }

    static func source(for connection: MobileConnection) -> String {
        switch connection.kind {
        case .token:
            return String(localized: "connections.source.token",
                          defaultValue: "Integration token · Billing")
        case .app:
            return connection.publisherHost.map {
                String(localized: "connections.source.appFrom",
                       defaultValue: "App details from \($0)")
            } ?? String(localized: "connections.source.unverifiedApp", defaultValue: "Unverified app")
        }
    }

    static func actionTitle(for connection: MobileConnection) -> String {
        switch connection.kind {
        case .token:
            return String(localized: "connections.action.revoke", defaultValue: "Revoke")
        case .app:
            return String(localized: "connections.action.disconnect", defaultValue: "Disconnect")
        }
    }

    static func detail(for connection: MobileConnection) -> String {
        let firstLine = connection.kind == .token
            ? String(localized: "connections.detail.created",
                     defaultValue: "Created \(shortDate(connection.createdAt))")
            : String(localized: "connections.detail.connected",
                     defaultValue: "Connected \(shortDate(connection.createdAt))")
        var parts = [firstLine]
        parts.append(connection.lastUsedAt.map {
            String(localized: "connections.detail.lastUsed",
                   defaultValue: "Last used \(shortDate($0))")
        } ?? String(localized: "connections.detail.neverUsed", defaultValue: "Never used"))
        if connection.siteCount > 1 {
            parts.append(String(localized: "connections.detail.sharedAcross",
                                defaultValue: """
                                Shared across \
                                \(connection.siteCount, format: .number.grouping(.never)) homes
                                """))
        }
        return parts.joined(separator: " · ")
    }

    private static func shortDate(_ date: Date) -> String {
        date.formatted(.dateTime.month(.abbreviated).day().year())
    }
}
