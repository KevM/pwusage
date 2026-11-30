import Foundation
import os
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("Outgoing requests attach X-PWUsage-App-Version header")
    func attachesAppVersionHeaderOnRequests() async throws {
        let recordedHeader = OSAllocatedUnfairLock<String?>(initialState: nil)
        let versionedAPI = PWUsageAPI(
            configuration: try AppConfiguration(apiOriginString: "https://pwusage.test", allowUnlistedHost: true),
            session: session,
            appVersion: "1.4.2+19"
        )
        StubURLProtocol.requestHandler = { request in
            recordedHeader.withLock {
                $0 = request.value(forHTTPHeaderField: SharedWebSession.appVersionHeaderField)
            }
            return (try Self.response(request, status: 200), Data("[]".utf8))
        }

        _ = try await versionedAPI.fetchSites()
        #expect(recordedHeader.withLock { $0 } == "1.4.2+19")
    }

    @Test("HTTP 426 decodes AppUpdateRequirement, invokes update handler, and throws updateRequired")
    func http426DecodesRequirementAndInvokesHandler() async throws {
        let received = OSAllocatedUnfairLock<AppUpdateRequirement?>(initialState: nil)
        let gatedAPI = PWUsageAPI(
            configuration: try AppConfiguration(apiOriginString: "https://pwusage.test", allowUnlistedHost: true),
            session: session,
            appVersion: "1.0.0+1",
            onUpdateRequired: { requirement in
                received.withLock { $0 = requirement }
            }
        )
        let payload = """
        {
          "error": "Update PWUsage to continue.",
          "code": "APP_UPDATE_REQUIRED",
          "minVersion": "1.2.0+5",
          "storeUrl": "https://apps.apple.com/app/id123456789"
        }
        """
        StubURLProtocol.requestHandler = { request in
            (try Self.response(request, status: 426), Data(payload.utf8))
        }

        let expected = AppUpdateRequirement(
            minVersion: "1.2.0+5",
            storeURL: URL(string: "https://apps.apple.com/app/id123456789"),
            message: "Update PWUsage to continue."
        )
        await #expect(throws: PWUsageAPIError.updateRequired(expected)) {
            _ = try await gatedAPI.fetchSites()
        }
        #expect(received.withLock { $0 } == expected)
    }

    @Test("HTTP 426 with missing body falls back safely and still invokes update handler")
    func http426WithEmptyBodyUsesFallback() async throws {
        let received = OSAllocatedUnfairLock<AppUpdateRequirement?>(initialState: nil)
        let gatedAPI = PWUsageAPI(
            configuration: try AppConfiguration(apiOriginString: "https://pwusage.test", allowUnlistedHost: true),
            session: session,
            appVersion: "1.0.0+1",
            onUpdateRequired: { requirement in
                received.withLock { $0 = requirement }
            }
        )
        StubURLProtocol.requestHandler = { request in
            (try Self.response(request, status: 426), Data())
        }

        await #expect(throws: PWUsageAPIError.updateRequired(.fallback)) {
            _ = try await gatedAPI.fetchSites()
        }
        #expect(received.withLock { $0 } == .fallback)
    }
}
