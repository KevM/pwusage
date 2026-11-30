import CryptoKit
import Foundation
import PWUsageCore

actor SolarLayoutRecordStore {
    static let shared = SolarLayoutRecordStore()

    private let directory: URL
    private let fileManager: FileManager
    private let activeAccountScopeProvider: @Sendable () -> String?
    private var cache: [SolarForecastSiteScope: SolarLayoutRecord] = [:]
    private var authority: WriteAuthority = .unrestricted
    private var onBindingChange: (@Sendable () async -> Void)?

    /// Who may write account layout records. Checked in the same actor turn as each
    /// write, with no suspension between the check and the synchronous disk commit.
    private enum WriteAuthority {
        /// No session has bound in this process yet: tests and launch-time writes that
        /// precede activation.
        case unrestricted
        case session(SolarCloudSession, any SolarLayoutSyncing)
        /// Signed out, or cleanup failed: nothing writes until the next activation.
        case closed
    }

    init(
        fileManager: FileManager = .default,
        directory: URL? = nil,
        activeAccountScopeProvider: @escaping @Sendable () -> String? = {
            UserDefaults.standard.string(forKey: PWUsageAppModel.accountScopeDefaultsKey)
        }
    ) {
        self.fileManager = fileManager
        self.activeAccountScopeProvider = activeAccountScopeProvider
        self.directory = directory ?? (fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory).appendingPathComponent("SolarLayout", isDirectory: true)
    }

    var hasEngine: Bool {
        guard case .session(let session, _) = authority else { return false }
        return session.hasEngine
    }

    var isWritable: Bool {
        switch authority {
        case .unrestricted: true
        case .session(let session, _): session.isValid
        case .closed: false
        }
    }

    /// Test seam: runs, possibly suspending, at the start of each binding change, so
    /// tests can resume an obsolete change after a replacement. Every ownership check
    /// below therefore follows the suspension.
    func setOnBindingChange(_ handler: (@Sendable () async -> Void)?) {
        onBindingChange = handler
    }

    func bind(_ session: SolarCloudSession, to sync: any SolarLayoutSyncing) async {
        await notifyBindingChange()
        // A late bind for a session revoked by sign-out must not reopen a closed store.
        guard session.isValid else { return }
        authority = .session(session, sync)
    }

    func close() async {
        await notifyBindingChange()
        authority = .closed
    }

    private func notifyBindingChange() async {
        if let handler = onBindingChange {
            await handler()
        }
    }

    func record(scope: SolarForecastSiteScope) throws -> SolarLayoutRecord? {
        if let record = cache[scope] { return record }
        guard fileManager.fileExists(atPath: fileURL(scope).path) else { return nil }
        let record = try JSONDecoder().decode(SolarLayoutRecord.self, from: Data(contentsOf: fileURL(scope)))
        cache[scope] = record
        return record
    }

    func response(scope: SolarForecastSiteScope, historyEnabled: Bool) throws -> MobileSolarLayoutResponse {
        guard historyEnabled else { return .disabled }
        guard let record = try record(scope: scope) else {
            return .enabled(location: nil, layout: nil, reason: .needsLocation)
        }
        return record.response(historyEnabled: true)
    }

    func setLocation(_ location: SolarHomeLocation, scope: SolarForecastSiteScope, at date: Date = .now) throws {
        try authorizeLocalWrite(scope)
        let rounded = Self.rounded(location)
        var value = try record(scope: scope) ?? SolarLayoutRecord(
            location: nil, locationSetAt: nil, result: nil, detectedAt: nil,
            attemptedAt: nil, detectorVersion: nil, resultLocation: nil)
        if !solarLocationsShareCoordinates(value.location, rounded) {
            value.result = nil
            value.detectedAt = nil
            value.attemptedAt = nil
            value.detectorVersion = nil
            value.resultLocation = nil
        }
        value.location = rounded
        value.locationSetAt = date
        try save(value, scope: scope)
    }

    /// Stores the owner's entered layout, or clears it with nil. A clear keeps its date so it syncs.
    func setManualLayout(_ layout: ManualSolarLayout?, scope: SolarForecastSiteScope, at date: Date = .now) throws {
        try authorizeLocalWrite(scope)
        var value = try record(scope: scope) ?? SolarLayoutRecord()
        value.manualLayout = layout
        value.manualSetAt = date
        try save(value, scope: scope)
    }

    @discardableResult
    func saveResult(
        _ result: DetectedSolarLayout, scope: SolarForecastSiteScope, for location: SolarHomeLocation, at date: Date
    ) throws -> Bool {
        try authorizeLocalWrite(scope)
        guard var value = try record(scope: scope),
              solarLocationsShareCoordinates(value.location, Self.rounded(location)) else {
            return false
        }
        value.result = result
        value.detectedAt = date
        value.attemptedAt = date
        value.detectorVersion = SolarLayoutDetector.version
        value.resultLocation = value.location
        try save(value, scope: scope)
        return true
    }

    @discardableResult
    func saveFailure(
        scope: SolarForecastSiteScope, for location: SolarHomeLocation, at date: Date
    ) throws -> Bool {
        try authorizeLocalWrite(scope)
        guard var value = try record(scope: scope),
              solarLocationsShareCoordinates(value.location, Self.rounded(location)) else {
            return false
        }
        let failed = DetectedSolarLayout(status: .failed, confidence: nil, reasons: [], planes: [], acClipKw: nil,
                                         historyDays: 0, clearDays: 0, firstDay: nil, lastDay: nil)
        value.result = failed
        value.detectedAt = date
        value.attemptedAt = date
        value.detectorVersion = SolarLayoutDetector.version
        value.resultLocation = value.location
        try save(value, scope: scope)
        return true
    }

    @discardableResult
    func applyRemoteRecord(
        _ remote: SolarLayoutRecord, scope: SolarForecastSiteScope
    ) throws -> SolarLayoutRemoteApplyOutcome {
        var appliedScopes = [scope]
        let merged = try mergeAndSave(remote, scope: scope)
        if let active = applyToActiveScopeIfNeeded(remote, sourceScope: scope) {
            appliedScopes.append(active)
        }
        return SolarLayoutRemoteApplyOutcome(record: merged, appliedScopes: appliedScopes)
    }

    @discardableResult
    func applyRemoteRecord(
        _ remote: SolarLayoutRecord, scope: SolarForecastSiteScope,
        from source: any SolarLayoutSyncing, engine token: SolarCloudEngineToken
    ) throws -> SolarLayoutRemoteApplyOutcome {
        // Validate at the write boundary so queued work cannot cross a stop, restart or sign-out.
        guard case .session(let session, let sync) = authority, sync === source, session.isCurrent(token)
        else { throw CancellationError() }
        return try applyRemoteRecord(remote, scope: scope)
    }

    @discardableResult
    private func mergeAndSave(_ remote: SolarLayoutRecord, scope: SolarForecastSiteScope) throws -> SolarLayoutRecord {
        let local = try record(scope: scope)
        let merged = SolarLayoutCloudMerge.merge(local: local, remote: remote)
        if merged != local {
            try save(merged, scope: scope)
        }
        return merged
    }

    private func applyToActiveScopeIfNeeded(
        _ remote: SolarLayoutRecord, sourceScope: SolarForecastSiteScope
    ) -> SolarForecastSiteScope? {
        guard let activeAccount = activeAccountScopeProvider(),
              !activeAccount.isEmpty,
              activeAccount != sourceScope.accountScopeID else { return nil }
        let activeScope = SolarForecastSiteScope(accountScopeID: activeAccount, siteID: sourceScope.siteID)
        _ = try? mergeAndSave(remote, scope: activeScope)
        return activeScope
    }

    private func authorizeLocalWrite(_ scope: SolarForecastSiteScope) throws {
        switch authority {
        case .unrestricted:
            return
        case .session(let session, _) where session.isValid && session.accountScopeID == scope.accountScopeID:
            return
        case .session, .closed:
            throw CancellationError()
        }
    }

    func remove(scope: SolarForecastSiteScope) throws {
        cache.removeValue(forKey: scope)
        try removeFile(fileURL(scope))
    }

    func removeAll() throws {
        cache.removeAll()
        guard fileManager.fileExists(atPath: directory.path) else { return }
        try fileManager.removeItem(at: directory)
    }

    private func save(_ record: SolarLayoutRecord, scope: SolarForecastSiteScope) throws {
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        var directoryValues = URLResourceValues()
        directoryValues.isExcludedFromBackup = true
        var protectedDirectory = directory
        try protectedDirectory.setResourceValues(directoryValues)
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: directory.path
        )
        let url = fileURL(scope)
        try JSONEncoder().encode(record).write(
            to: url,
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
        // Atomic replacement has committed. Keep memory aligned with disk even if
        // applying protection or backup metadata below fails.
        cache[scope] = record
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: url.path
        )
        var fileValues = URLResourceValues()
        fileValues.isExcludedFromBackup = true
        var protectedFile = url
        try protectedFile.setResourceValues(fileValues)
    }

    private func removeFile(_ url: URL) throws {
        do { try fileManager.removeItem(at: url) } catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }

    private func fileURL(_ scope: SolarForecastSiteScope) -> URL {
        let key = "\(scope.accountScopeID)|\(scope.siteID)"
        let hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent("\(hash).json")
    }

    private static func rounded(_ location: SolarHomeLocation) -> SolarHomeLocation {
        location.rounded
    }
}
