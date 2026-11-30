import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Connections presentation")
struct ConnectionsPresentationTests {
    private let origin = URL(string: "https://pwusage.test")!

    @Test("The MCP address, setup steps and billing endpoint hang off the server")
    func addresses() {
        #expect(ConnectionsPresentation.mcpServerURL(origin: origin).absoluteString == "https://pwusage.test/api/mcp")
        #expect(ConnectionsPresentation.setupStepsURL(origin: origin).absoluteString == "https://pwusage.test/mcp")
        let curl = #"curl --include --header "Authorization: Bearer $PWUSAGE_TOKEN" "#
            + #""https://pwusage.test/api/integrations/v1/billing""#
        #expect(ConnectionsPresentation.curlExample(origin: origin) == curl)
    }

    @Test("Each row says where it came from and what its button does")
    func sourceAndAction() {
        let token = MobileConnection.fixture(id: "t", kind: .token)
        let verified = MobileConnection.fixture(id: "a", kind: .app, publisherHost: "claude.ai")
        let unverified = MobileConnection.fixture(id: "u", kind: .app)
        #expect(ConnectionsPresentation.source(for: token) == "Integration token · Billing")
        #expect(ConnectionsPresentation.source(for: verified) == "App details from claude.ai")
        #expect(ConnectionsPresentation.source(for: unverified) == "Unverified app")
        #expect(ConnectionsPresentation.actionTitle(for: token) == "Revoke")
        #expect(ConnectionsPresentation.actionTitle(for: verified) == "Disconnect")
    }

    @Test("The detail line names use and sharing like the web")
    func detail() {
        let unused = ConnectionsPresentation.detail(for: .fixture(id: "t", kind: .token))
        #expect(unused.hasPrefix("Created "))
        #expect(unused.hasSuffix(" · Never used"))
        let shared = ConnectionsPresentation.detail(for: .fixture(
            id: "a", kind: .app, lastUsedAt: Date(timeIntervalSince1970: 1_793_620_800), siteCount: 3))
        #expect(shared.hasPrefix("Connected "))
        #expect(shared.contains(" · Last used "))
        #expect(shared.hasSuffix(" · Shared across 3 homes"))
    }
}
