import Foundation
@testable import PWUsage
import Testing

@Suite("App Configuration Tests")
struct AppConfigurationTests {
    @Test("Defaults to production API origin")
    func defaultsToProductionAPIOrigin() throws {
        let configuration = try AppConfiguration()

        #expect(configuration.apiOrigin.absoluteString == "https://gridsquirrel.app")
    }

    @Test("Accepts injected HTTPS origin")
    func acceptsInjectedHTTPSOrigin() throws {
        let configuration = try AppConfiguration(
            apiOrigin: try #require(URL(string: "https://example.test")),
            allowUnlistedHost: true
        )

        #expect(configuration.apiOrigin.absoluteString == "https://example.test")
    }

    @Test("Release rejects non-HTTPS origin")
    func releaseRejectsNonHTTPSOrigin() {
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration(apiOriginString: "http://localhost:3000")
        }
    }

    @Test("Rejects origin with path")
    func rejectsOriginWithPath() {
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration(apiOriginString: "https://gridsquirrel.app/api")
        }
    }

    @Test("Rejects malformed origin")
    func rejectsMalformedOrigin() {
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration(apiOriginString: "not a url")
        }
    }

    @Test("Debug allows local HTTP origin")
    func debugAllowsLocalHTTPOrigin() throws {
        let configuration = try AppConfiguration(apiOriginString: "http://localhost:3000", isRelease: false)

        #expect(configuration.apiOrigin.host == "localhost")
    }

    @Test("Release rejects an unlisted host with no extra argument")
    func releaseRejectsUnlistedHostByDefault() {
        // The regression pin: a Release configuration is allowlisted by default,
        // so skipping the argument cannot quietly skip the check.
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration(apiOriginString: "https://example.test")
        }
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration(apiOrigin: URL(string: "https://evil.test")!)
        }
    }

    @Test("Release accepts the allowlisted host with no extra argument")
    func releaseAcceptsAllowlistedHostByDefault() throws {
        let fromString = try AppConfiguration(apiOriginString: "https://gridsquirrel.app")
        let fromURL = try AppConfiguration(apiOrigin: try #require(URL(string: "https://gridsquirrel.app")))

        #expect(fromString.apiOrigin.host == "gridsquirrel.app")
        #expect(fromURL.apiOrigin.host == "gridsquirrel.app")
    }

    @Test("Debug accepts an unlisted host with no extra argument")
    func debugAcceptsUnlistedHostByDefault() throws {
        let secure = try AppConfiguration(apiOriginString: "https://example.test", isRelease: false)
        let local = try AppConfiguration(apiOriginString: "http://localhost:5174", isRelease: false)

        #expect(secure.apiOrigin.host == "example.test")
        #expect(local.apiOrigin.absoluteString == "http://localhost:5174")
    }

    @Test("The host allowlist opt-out is explicit and still requires HTTPS")
    func hostAllowlistOptOutIsExplicit() throws {
        let configuration = try AppConfiguration(
            apiOriginString: "https://example.test",
            allowUnlistedHost: true
        )

        #expect(configuration.apiOrigin.host == "example.test")
        // Opting out of the allowlist is not opting out of Release entirely.
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration(apiOriginString: "http://example.test", allowUnlistedHost: true)
        }
    }

    @Test("Release accepts the production origin")
    func releaseAcceptsProductionAPIOrigin() throws {
        let configuration = try AppConfiguration.fromBundle(
            environment: ["PWUSAGE_API_ORIGIN": "https://gridsquirrel.app"],
            isDebug: false
        )

        #expect(configuration.apiOrigin.absoluteString == "https://gridsquirrel.app")
    }

    @Test("Release rejects the old production host after the domain move")
    func releaseRejectsTheOldProductionHost() {
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration.fromBundle(
                environment: ["PWUSAGE_API_ORIGIN": "https://pwusage.fm.rodeo"],
                isDebug: false
            )
        }
    }

    @Test("Release rejects the beta origin")
    func releaseRejectsBetaAPIOrigin() {
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration.fromBundle(
                environment: ["PWUSAGE_API_ORIGIN": "https://pwusagebeta.fm.rodeo"],
                isDebug: false
            )
        }
    }

    @Test("Release rejects the production host on a nonstandard port")
    func releaseRejectsNonstandardPortOnAllowlistedHost() {
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration(apiOriginString: "https://gridsquirrel.app:8443")
        }
    }

    @Test("Release accepts an explicit :443 as the same origin as no port")
    func releaseAcceptsExplicitHTTPSDefaultPort() throws {
        let configuration = try AppConfiguration(apiOriginString: "https://gridsquirrel.app:443")

        #expect(configuration.apiOrigin.port == 443)
    }

    @Test("The port check is not waived by the host allowlist opt-out")
    func hostAllowlistOptOutDoesNotWaiveThePortCheck() {
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration(apiOriginString: "https://pwusage.test:8443", allowUnlistedHost: true)
        }
    }

    @Test("Debug allows a local HTTP origin from the environment")
    func debugAllowsLocalHTTPOriginFromEnvironment() throws {
        let configuration = try AppConfiguration.fromBundle(
            environment: ["PWUSAGE_API_ORIGIN": "http://localhost:5174"],
            isDebug: true
        )

        #expect(configuration.apiOrigin.absoluteString == "http://localhost:5174")
    }

    @Test("Debug falls back to beta, never production, when the origin is invalid")
    func debugFallsBackToBetaAPIOrigin() throws {
        let configuration = try AppConfiguration.fromBundle(
            environment: ["PWUSAGE_API_ORIGIN": "not a url"],
            isDebug: true
        )

        #expect(configuration.apiOrigin == AppConfiguration.debugFallbackAPIOrigin)
        #expect(configuration.apiOrigin.host == "beta.gridsquirrel.app")
        #expect(configuration.initializationError != nil)
    }

    @Test("The Debug fallback is the beta Grid Squirrel host")
    func debugFallbackIsBetaGridSquirrel() {
        #expect(AppConfiguration.debugFallbackAPIOrigin.absoluteString == "https://beta.gridsquirrel.app")
    }

    @Test("Release throws rather than defaulting when the origin is invalid")
    func releaseThrowsWhenOriginIsInvalid() {
        #expect(throws: AppConfiguration.ValidationError.invalidOrigin) {
            try AppConfiguration.fromBundle(
                environment: ["PWUSAGE_API_ORIGIN": "not a url"],
                isDebug: false
            )
        }
    }

    @Test("Demo configuration is safe and uses default API origin")
    func demoConfigurationIsSafe() {
        let configuration = AppConfiguration.demo
        #expect(configuration.apiOrigin == AppConfiguration.defaultAPIOrigin)
        #expect(configuration.initializationError == nil)
    }
}
