import Foundation
@testable import PWUsageCore
import Testing

@Suite("Connections contract")
struct MobileConnectionContractTests {
    @Test("Connections decode the grants list, with or without a last use and publisher")
    func decodesConnections() throws {
        let json = """
        {"grants":[
          {"id":"g-1","kind":"app","clientId":"c1","clientName":"Claude","clientUri":"https://claude.ai",
           "scopes":["mcp:read"],"createdAt":"2026-11-03T15:00:00.000Z","lastUsedAt":"2026-11-04T15:00:00.000Z",
           "maxExpiresAt":"2027-11-03T15:00:00.000Z","siteCount":2,"publisherHost":"claude.ai"},
          {"id":"g-2","kind":"token","clientId":"c2","clientName":"Script","clientUri":null,
           "scopes":["billing:read"],"createdAt":"2026-11-03T15:00:00.000Z","lastUsedAt":null,
           "maxExpiresAt":null,"siteCount":1,"publisherHost":null}
        ]}
        """
        let response = try MobileContractDecoder.make().decode(MobileConnectionsResponse.self, from: Data(json.utf8))
        #expect(response.grants.map(\.id) == ["g-1", "g-2"])
        #expect(response.grants.map(\.kind) == [.app, .token])
        #expect(response.grants[0].createdAt == Date(timeIntervalSince1970: 1_793_718_000))
        #expect(response.grants[0].lastUsedAt == Date(timeIntervalSince1970: 1_793_804_400))
        #expect(response.grants[0].publisherHost == "claude.ai")
        #expect(response.grants[0].siteCount == 2)
        #expect(response.grants[1].lastUsedAt == nil)
        #expect(response.grants[1].publisherHost == nil)
    }

    @Test("A created token decodes its grant and the token shown once")
    func decodesCreatedToken() throws {
        let json = """
        {"grant":{"id":"g-3","kind":"token","clientId":"c","clientName":"Home Assistant","clientUri":null,
         "scopes":["billing:read"],"createdAt":"2026-11-03T15:00:00.000Z","lastUsedAt":null,"maxExpiresAt":null,
         "siteCount":1,"publisherHost":null},"token":"pwu_int_secret"}
        """
        let created = try MobileContractDecoder.make().decode(CreatedIntegrationToken.self, from: Data(json.utf8))
        #expect(created.grant.id == "g-3")
        #expect(created.token == "pwu_int_secret")
    }
}
