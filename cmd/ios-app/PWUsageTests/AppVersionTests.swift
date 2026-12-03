@testable import PWUsage
import Testing

@Suite("App Version Tests")
struct AppVersionTests {
    @Test("Appends the build number to the marketing version")
    func appendsBuildNumber() {
        let version = AppVersion(info: ["CFBundleShortVersionString": "1.0.0", "CFBundleVersion": "14"])

        #expect(version.displayString == "1.0.0.14")
    }

    @Test("Shows the marketing version alone when the build number is missing")
    func marketingVersionOnly() {
        let version = AppVersion(info: ["CFBundleShortVersionString": "1.0.0"])

        #expect(version.displayString == "1.0.0")
    }

    @Test("Shows the build number alone when the marketing version is missing")
    func buildNumberOnly() {
        let version = AppVersion(info: ["CFBundleVersion": "14"])

        #expect(version.displayString == "14")
    }

    @Test("Is nil when the bundle declares neither")
    func neitherDeclared() {
        #expect(AppVersion(info: [:]).displayString == nil)
        #expect(AppVersion(info: ["CFBundleShortVersionString": " ", "CFBundleVersion": ""]).displayString == nil)
    }
}
