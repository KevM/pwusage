import Foundation
@testable import PWUsageCore
import Testing

@Suite("AppUpdateRequirement")
struct AppUpdateRequirementTests {
    @Test("Decodes server 426 payload fields")
    func decodesServerPayload() throws {
        let json = """
        {
          "error": "Update PWUsage to continue.",
          "code": "APP_UPDATE_REQUIRED",
          "minVersion": "1.3.0+10",
          "storeUrl": "https://testflight.apple.com"
        }
        """
        let decoded = try JSONDecoder().decode(AppUpdateRequirement.self, from: Data(json.utf8))
        #expect(decoded.minVersion == "1.3.0+10")
        #expect(decoded.storeURL == URL(string: "https://testflight.apple.com"))
        #expect(decoded.message == "Update PWUsage to continue.")
    }

    @Test("PWUsageAPIError.updateRequired exposes concise errorDescription")
    func errorDescriptionUsesMessageOrDefault() {
        let withMessage = PWUsageAPIError.updateRequired(
            AppUpdateRequirement(minVersion: "1.2.0", storeURL: nil, message: "Custom update copy.")
        )
        #expect(withMessage.errorDescription == "Custom update copy.")

        let withoutMessage = PWUsageAPIError.updateRequired(
            AppUpdateRequirement(minVersion: "1.2.0", storeURL: nil, message: nil)
        )
        #expect(withoutMessage.errorDescription == "Update PWUsage to continue.")
    }
}
