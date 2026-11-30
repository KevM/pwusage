import Foundation
import PWUsageCore

enum SolarLocationShareResult: Equatable {
    case shared
    case denied
    case restricted
    case unavailable
    case failed
    /// The account or site changed before the fix arrived, so nothing was sent.
    case cancelled

    /// Only a permission the user can change in Settings gets the Open Settings button.
    var offersOpenSettings: Bool { self == .denied || self == .restricted }
}

extension DashboardCoordinator {
    /// Called only after the user confirmed they are at `confirmedSiteID`. Takes one fix and
    /// saves it to the server.
    func shareHomeLocation(
        confirmedSiteID: String,
        provider: any HomeLocationProviding
    ) async -> SolarLocationShareResult {
        guard canRequestAccountData, let accountScopeID,
              confirmedSiteID == selectedSiteID else { return .cancelled }
        let generation = siteGeneration
        let location: SolarHomeLocation
        do {
            location = try await provider.currentRoundedLocation()
        } catch let error as HomeLocationError {
            switch error {
            case .denied: return .denied
            case .restricted: return .restricted
            case .unavailable: return .unavailable
            }
        } catch {
            return .cancelled
        }
        guard generation == siteGeneration, accountScopeID == self.accountScopeID else { return .cancelled }
        return await saveHomeLocation(location, confirmedSiteID: confirmedSiteID)
    }

    /// Saves a location the user chose for `confirmedSiteID` (a fix, a searched place or a map
    /// pin) to the server, rounded before it is sent. The server clears a result fitted for the
    /// old location and looks again.
    func saveHomeLocation(_ location: SolarHomeLocation, confirmedSiteID: String) async -> SolarLocationShareResult {
        guard canRequestAccountData, let accountScopeID, confirmedSiteID == selectedSiteID else { return .cancelled }
        let generation = siteGeneration
        let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: confirmedSiteID)
        do {
            guard let solarSetup else { return .failed }
            try await solarSetup.setLocation(location, scope: scope)
        } catch {
            return .failed
        }
        guard generation == siteGeneration, confirmedSiteID == selectedSiteID else { return .cancelled }
        invalidateSolarLayout()
        await loadTimingDetailAppeared(surface: nil)
        // A new location replaces any country inferred from the old one.
        if let stored = await savedTimeline(for: scope)?.timeline.rateCountry {
            Task { [weak self] in await self?.syncSiteRateCountry(stored: stored) }
        }
        return .shared
    }

    /// Revalidate setup on entry even if the forecast cannot run for this site.
    func solarSettingsAppeared() async {
        guard canRequestAccountData, !Task.isCancelled else { return }
        solarSurfaceAppeared(.settings)
        guard let scope = solarScope else { return }
        _ = try? await solarSetup?.refresh(scope: scope)
    }
}
