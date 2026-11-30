import Foundation
import PWUsageCore

/// The Connections screen's copy, matching the web Connections page.
enum ConnectionsPresentation {
    static let title = "Connections"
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
        case .token: "Integration token · Billing"
        case .app: connection.publisherHost.map { "App details from \($0)" } ?? "Unverified app"
        }
    }

    static func actionTitle(for connection: MobileConnection) -> String {
        connection.kind == .token ? "Revoke" : "Disconnect"
    }

    static func detail(for connection: MobileConnection) -> String {
        let started = connection.kind == .token ? "Created" : "Connected"
        var parts = ["\(started) \(shortDate(connection.createdAt))"]
        parts.append(connection.lastUsedAt.map { "Last used \(shortDate($0))" } ?? "Never used")
        if connection.siteCount > 1 { parts.append("Shared across \(connection.siteCount) homes") }
        return parts.joined(separator: " · ")
    }

    private static func shortDate(_ date: Date) -> String {
        date.formatted(.dateTime.month(.abbreviated).day().year())
    }
}
