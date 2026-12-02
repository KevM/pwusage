import Foundation
@testable import PWUsage
import PWUsageCore

/// Application API fakes that predate modular power/today support return minimal stubs.
extension PWUsageApplicationAPI {
    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func refreshToday(
        siteID: String,
        request: SiteTodayRefreshRequest
    ) async throws -> SiteTodayRefreshResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func fetchSiteDays(
        siteID: String, from: String, changedSince: Date?
    ) async throws -> SiteDaysResponse {
        SiteDaysResponse(timeZone: .gmt, days: [], nextFrom: nil)
    }

    /// Fakes that predate the billing day have no server to save it to.
    func setBillingDay(siteID: String, day: Int) async throws -> MobileBillingDay {
        throw PWUsageAPIError.invalidResponse
    }
}

extension PWUsageApplicationAPI {
    /// Fakes that predate Trmnl management have no devices to list.
    func fetchTrmnlDevices(siteID: String) async throws -> [TrmnlDevice] { [] }

    func fetchTrmnlPreview(siteID: String, screen: TrmnlComponentConfig?) async throws -> String {
        throw PWUsageAPIError.invalidResponse
    }

    func fetchTrmnlScreens(uuid: String) async throws -> [TrmnlManagedScreen] {
        throw PWUsageAPIError.invalidResponse
    }

    func saveTrmnlScreens(_ screens: [TrmnlManagedScreen], for device: TrmnlDevice, siteID: String) async throws {
        throw PWUsageAPIError.invalidResponse
    }
}

extension PWUsageApplicationAPI {
    /// Fakes that predate server-side Jobs have no list to fetch or change.
    func fetchJobs(siteID: String) async throws -> [SiteJob] { [] }

    func send(_ request: SiteJobRequest, siteID: String) async throws -> SiteJobsResult {
        throw PWUsageAPIError.invalidResponse
    }

    /// Fakes that predate server-side solar setup have no server to read or write it.
    func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch {
        throw PWUsageAPIError.invalidResponse
    }

    func saveLocation(_ location: SolarHomeLocation, siteID: String) async throws -> SolarSystemFetch {
        throw PWUsageAPIError.invalidResponse
    }

    func saveManualLayout(_ layout: ServerManualLayout, siteID: String) async throws -> SolarSystemFetch {
        throw PWUsageAPIError.invalidResponse
    }

    func clearManualLayout(siteID: String) async throws -> SolarSystemFetch { throw PWUsageAPIError.invalidResponse }

    func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge { .accepted }

    func restartOnboarding(siteID: String) async throws -> SolarSystemFetch { throw PWUsageAPIError.invalidResponse }
}
