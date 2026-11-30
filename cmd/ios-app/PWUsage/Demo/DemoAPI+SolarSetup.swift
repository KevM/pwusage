import Foundation
import PWUsageCore

/// The demo keeps its solar setup on the device, so none of the server's routes are reachable.
extension DemoAPI {
    func fetchSolarSystem(siteID _: String, etag _: String?, acknowledgingReveal _: Bool) async throws
        -> SolarSystemFetch { throw PWUsageAPIError.invalidResponse }

    func saveLocation(_: SolarHomeLocation, siteID _: String) async throws -> SolarSystemFetch {
        throw PWUsageAPIError.invalidResponse
    }

    func clearLocation(siteID _: String) async throws -> SolarSystemFetch { throw PWUsageAPIError.invalidResponse }

    func saveManualLayout(_: ServerManualLayout, siteID _: String) async throws -> SolarSystemFetch {
        throw PWUsageAPIError.invalidResponse
    }

    func clearManualLayout(siteID _: String) async throws -> SolarSystemFetch {
        throw PWUsageAPIError.invalidResponse
    }

    func importSolarSetup(
        _: SolarSetupUpload, siteID _: String
    ) async throws -> SolarSetupImport { throw PWUsageAPIError.invalidResponse }

    func nudgeOnboarding(siteID _: String) async throws -> SolarSetupNudge { .accepted }

    func restartOnboarding(siteID _: String) async throws -> SolarSystemFetch { throw PWUsageAPIError.invalidResponse }
}
