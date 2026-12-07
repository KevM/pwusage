import Combine
import PWUsageCore
import SwiftUI

extension PWUsageAppModel {
    func requireAppUpdate(_ requirement: AppUpdateRequirement) {
        requiredUpdate = requirement
    }

    func retryAfterUpdateRequired() async {
        do {
            let availableSites = try await api.fetchSites()
            requiredUpdate = nil
            if screenState == .signedIn, sessionVerified, let coordinator {
                await coordinator.refreshAll(trigger: .userGesture)
            } else {
                let generation = claimSiteInstall()
                await installAuthorizedSites(availableSites, generation: generation)
            }
        } catch PWUsageAPIError.updateRequired(let requirement) {
            requireAppUpdate(requirement)
        } catch let error as PWUsageAPIError where error == .signInRequired {
            requiredUpdate = nil
            await invalidateSession(message: String(localized: "auth.signIn.sessionExpired",
                                                    defaultValue: "Your session expired. Sign in to continue."))
        } catch {
            // Keep the update gate active until a server response confirms compatibility.
        }
    }

    func openSitePicker() {
        guard screenState == .signedIn, !sites.isEmpty else { return }
        isSitePickerPresented = true
    }

    func signOut() async {
        if isDemo { return presentDemoSheet() }
        guard !isSigningOut else { return }
        isSigningOut = true
        defer { isSigningOut = false }
        // First, while the session cookie can still unregister this device's pushes.
        await liveActivities?.signOut()
        pendingBatteryHoldSiteID = nil
        batteryHoldNavigationMessage = nil
        screenState = .signedOut
        signInMessage = nil
        teardownCoordinator()
        var cleanupFailed = false
        do {
            try await authService.logout()
        } catch let error as MobileAuthService.AuthError where error == .forecastCleanupFailed {
            cleanupFailed = true
        } catch {
            // A remote logout failure does not prevent local sign-out.
        }
        coordinator = nil
        coordinatorAuthSubscription = nil
        sites = []
        selectedSiteID = nil
        isSitePickerPresented = false
        userDefaults.removeObject(forKey: Self.selectedSiteDefaultsKey)
        clearSelectedTab()
        await clearAccountScopeID()
        screenState = .signedOut
        solarCleanupPending = cleanupFailed
        signInMessage = cleanupFailed
            ? String(localized: "auth.signIn.cleanupFailed",
                     defaultValue: "Could not clear local solar forecast data. Try again.")
            : nil
    }

    func sessionExpired() async {
        guard !isSigningOut else { return }
        await invalidateSession(message: String(localized: "auth.signIn.sessionExpired",
                                                defaultValue: "Your session expired. Sign in to continue."))
    }

    func invalidateSession(message: String?) async {
        guard !isSigningOut else { return }
        teardownCoordinator()
        await liveActivities?.sessionInvalidated()
        var cleanupFailed = false
        do {
            try await authService.invalidateAuthenticatedSession()
        } catch {
            cleanupFailed = true
        }
        isSitePickerPresented = false
        coordinator = nil
        coordinatorAuthSubscription = nil
        sites = []
        selectedSiteID = nil
        userDefaults.removeObject(forKey: Self.selectedSiteDefaultsKey)
        clearSelectedTab()
        await clearAccountScopeID()
        screenState = .signedOut
        solarCleanupPending = cleanupFailed
        signInMessage = cleanupFailed
            ? String(localized: "auth.signIn.cleanupFailed",
                     defaultValue: "Could not clear local solar forecast data. Try again.")
            : message
    }

    /// The coordinator must not outlive the session. `authenticationInvalidated`
    /// discards in-flight work; going inactive is what actually stops the
    /// polling timer, which otherwise keeps a strong reference and keeps asking
    /// for authenticated data after the user has signed out.
    func teardownCoordinator() {
        siteHistory?.stop()
        solarProgress.stop()
        siteInstallGeneration += 1
        sessionVerified = false
        siteStore?.clear()
        controlSiteStore?.clear()
        // End the stores first: a reply still on its way would otherwise save the Jobs again.
        jobsStores.values.forEach { $0.invalidate() }
        jobsStores.removeAll()
        SiteJobsCache(userDefaults: userDefaults).removeAll()
        coordinatorAuthSubscription = nil
        coordinator?.authenticationInvalidated()
        coordinator?.scenePhaseChanged(isActive: false)
    }
}
