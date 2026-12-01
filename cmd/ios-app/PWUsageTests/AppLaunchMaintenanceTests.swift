import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("App launch maintenance")
struct AppLaunchMaintenanceTests {
    @Test("The legacy on-device Jobs key is removed once, and a second launch is a no-op")
    func removesLegacyJobsKey() async throws {
        let suite = "AppLaunchMaintenanceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(Data("[]".utf8), forKey: LoadProfileStore.legacyStorageKey)
        func launch() async throws {
            try await AppLaunchMaintenance.run(
                defaults: defaults, buildVersion: nil,
                sweepLegacySolcast: {}, clearSessionCookie: {}, reloadControls: {})
        }
        try await launch()
        #expect(defaults.object(forKey: LoadProfileStore.legacyStorageKey) == nil)
        try await launch()
        #expect(defaults.object(forKey: LoadProfileStore.legacyStorageKey) == nil)
    }

    @Test("The retired onboarding, reveal, layout record, iCloud state and upload ledger files are removed")
    func removesRetiredSolarFiles() throws {
        let fileManager = FileManager.default
        let support = fileManager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? fileManager.removeItem(at: support) }
        let onboarding = support.appendingPathComponent("SiteHistoryOnboarding", isDirectory: true)
        let layout = support.appendingPathComponent("SolarLayout", isDirectory: true)
        let server = support.appendingPathComponent("ServerSolarSystem", isDirectory: true)
        for folder in [onboarding, layout, server] {
            try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let retired = [
            onboarding.appendingPathComponent("progress.json"),
            onboarding.appendingPathComponent("day-ledger.json"),
            support.appendingPathComponent("SolarLayout-reveals.json"),
            support.appendingPathComponent("SolarLayout-unsynced.json"),
            layout.appendingPathComponent("record.json"),
            layout.appendingPathComponent("sync-engine-state.json"),
            support.appendingPathComponent("SolarSetupUploads.json")
        ]
        let kept = server.appendingPathComponent("body.json")
        for url in retired + [kept] { try Data("{}".utf8).write(to: url) }

        AppLaunchMaintenance.removeRetiredSolarFiles(in: support, fileManager: fileManager)
        // A second launch finds nothing to remove and does not fail.
        AppLaunchMaintenance.removeRetiredSolarFiles(in: support, fileManager: fileManager)

        #expect(!fileManager.fileExists(atPath: onboarding.path))
        #expect(!fileManager.fileExists(atPath: layout.path))
        for url in retired { #expect(!fileManager.fileExists(atPath: url.path)) }
        #expect(fileManager.fileExists(atPath: kept.path))
    }

    @Test("The retired iCloud zone marker is removed at launch")
    func removesRetiredCloudDefaults() async throws {
        let suite = "AppLaunchMaintenanceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(true, forKey: "pwusage.solarLayoutZoneSaved")
        try await AppLaunchMaintenance.run(
            defaults: defaults, buildVersion: nil,
            sweepLegacySolcast: {}, clearSessionCookie: {}, reloadControls: {}, removeRetiredFiles: {})
        #expect(defaults.object(forKey: "pwusage.solarLayoutZoneSaved") == nil)
    }

    @Test("First launch sweeps once and controls reload only when the build changes")
    func installationAndBuildMarkers() async throws {
        let suite = "AppLaunchMaintenanceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set("saved-site", forKey: "controlSite")
        var sweeps = 0
        var reloads = 0
        var cookieClears = 0
        func launch(_ build: String?) async throws {
            try await AppLaunchMaintenance.run(
                defaults: defaults, buildVersion: build,
                sweepLegacySolcast: { sweeps += 1 },
                clearSessionCookie: { cookieClears += 1 },
                reloadControls: { reloads += 1 }
            )
        }

        try await launch("1")
        #expect(sweeps == 1)
        #expect(cookieClears == 1)
        #expect(reloads == 1)
        try await launch("1")
        #expect(sweeps == 1)
        #expect(cookieClears == 1)
        #expect(reloads == 1)
        try await launch("2")
        #expect(sweeps == 1)
        #expect(cookieClears == 1)
        #expect(reloads == 2)
        try await launch(nil)
        #expect(reloads == 2)
        #expect(defaults.string(forKey: "controlSite") == "saved-site")

        // A reinstall removes sandbox defaults while Keychain items and the
        // app-group cookie jar may remain.
        defaults.removePersistentDomain(forName: suite)
        try await launch("2")
        #expect(sweeps == 2)
        #expect(cookieClears == 2)
    }

    /// The demo lives in memory, but a session killed mid-demo never reaches
    /// Exit Demo, so its suite and temporary files would outlive the relaunch.
    @Test("Every launch clears what a killed demo left behind")
    func clearsDemoLeftovers() async throws {
        let suite = "AppLaunchMaintenanceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var demoClears = 0
        for _ in 0 ..< 2 {
            try await AppLaunchMaintenance.run(
                defaults: defaults, buildVersion: "1",
                sweepLegacySolcast: {},
                clearSessionCookie: {},
                reloadControls: {},
                clearDemo: { demoClears += 1 }
            )
        }
        #expect(demoClears == 2)
    }

    @Test("An existing installation runs the legacy sweep once")
    func upgradeRunsLegacySweep() async throws {
        let suite = "AppLaunchMaintenanceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(true, forKey: AppLaunchMaintenance.credentialSweepKey)
        var sweeps = 0
        var cookieClears = 0
        func launch() async throws {
            try await AppLaunchMaintenance.run(
                defaults: defaults, buildVersion: "2",
                sweepLegacySolcast: { sweeps += 1 },
                clearSessionCookie: { cookieClears += 1 },
                reloadControls: {}
            )
        }
        try await launch()
        #expect(sweeps == 1)
        #expect(cookieClears == 0)
        #expect(defaults.bool(forKey: AppLaunchMaintenance.solcastSweepKey))
        try await launch()
        #expect(sweeps == 1)
    }

    @Test("Failed sweep does not mark installation complete and retries next launch")
    func failedSweepRetries() async throws {
        let suite = "AppLaunchMaintenanceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        enum SweepError: Error { case locked }
        await #expect(throws: SweepError.locked) {
            try await AppLaunchMaintenance.run(
                defaults: defaults, buildVersion: "1",
                sweepLegacySolcast: { throw SweepError.locked },
                clearSessionCookie: {},
                reloadControls: { Issue.record("Must not launch after failed credential sweep") }
            )
        }
        #expect(!defaults.bool(forKey: AppLaunchMaintenance.credentialSweepKey))
        try await AppLaunchMaintenance.run(
            defaults: defaults, buildVersion: "1",
            sweepLegacySolcast: {}, clearSessionCookie: {}, reloadControls: {}
        )
        #expect(defaults.bool(forKey: AppLaunchMaintenance.credentialSweepKey))
    }
}
