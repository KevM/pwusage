import Foundation
import PWUsageCore
import Security

/// Installation markers live in the sandbox so deleting the app resets them.
@MainActor
enum AppLaunchMaintenance {
    static let credentialSweepKey = "installationCredentialSweepCompleted"
    static let solcastSweepKey = "legacySolcastSweepCompleted"
    static let controlBuildKey = "lastReloadedControlBuild"
    /// Set by the retired iCloud layout sync once its record zone existed.
    static let retiredCloudZoneKey = "pwusage.solarLayoutZoneSaved"

    static func run(
        defaults: UserDefaults,
        buildVersion: String?,
        sweepLegacySolcast: @MainActor () async throws -> Void = { try await Self.sweepLegacySolcast() },
        clearSessionCookie: @MainActor () -> Void,
        reloadControls: @MainActor () -> Void,
        clearDemo: @MainActor () -> Void = {},
        removeRetiredFiles: @MainActor () -> Void = { Self.removeRetiredSolarFiles() }
    ) async throws {
        // The demo is never persisted, but one killed mid-session never reached
        // Exit Demo and left its defaults suite and temporary files behind.
        clearDemo()
        // Jobs live on the server now; the old on-device list is never read again.
        defaults.removeObject(forKey: LoadProfileStore.legacyStorageKey)
        defaults.removeObject(forKey: retiredCloudZoneKey)
        removeRetiredFiles()
        if !defaults.bool(forKey: credentialSweepKey) {
            clearSessionCookie()
            try await sweepLegacySolcast()
            defaults.set(true, forKey: credentialSweepKey)
            defaults.set(true, forKey: solcastSweepKey)
        } else if !defaults.bool(forKey: solcastSweepKey) {
            try await sweepLegacySolcast()
            defaults.set(true, forKey: solcastSweepKey)
        }
        if let buildVersion, defaults.string(forKey: controlBuildKey) != buildVersion {
            reloadControls()
            defaults.set(buildVersion, forKey: controlBuildKey)
        }
    }

    /// One-time sweep to delete legacy Solcast Keychain items and obsolete solar forecast state files.
    static func sweepLegacySolcast(
        service: String = Bundle.main.bundleIdentifier ?? "fm.rodeo.pwusage",
        fileManager: FileManager = .default
    ) async throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: kSecAttrSynchronizableAny
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError.status(status)
        }

        if let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            let directory = appSupport.appendingPathComponent("SolarForecast", isDirectory: true)
            try? fileManager.removeItem(at: directory)
        }
    }

    /// What the server owns now: the on-device onboarding's progress and day ledger, the layout
    /// store's reveal and unsynced markers, the phone's own layout records with the iCloud sync
    /// state beside them (`SolarLayout/`), and the one-time upload's ledger. Cheap enough to run
    /// on every launch.
    static func removeRetiredSolarFiles(
        in support: URL? = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
        fileManager: FileManager = .default
    ) {
        guard let support else { return }
        let retired = [
            "SiteHistoryOnboarding", "SolarLayout-reveals.json", "SolarLayout-unsynced.json",
            "SolarLayout", "SolarSetupUploads.json"
        ]
        for name in retired {
            try? fileManager.removeItem(at: support.appendingPathComponent(name))
        }
    }

    enum KeychainError: Error { case status(OSStatus) }
}
