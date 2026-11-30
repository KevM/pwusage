import Foundation
import PWUsageCore

/// Which accounts and sites have already sent the phone's solar setup to the server, so the one-time
/// import never repeats. One small file, `Application Support/SolarSetupUploads.json`, mapping
/// `"<account>|<site>"` to the moment the server answered; it stays out of backups, since a restored
/// phone has no account scope that matches it.
actor SolarSetupUploadLedger {
    static let shared = SolarSetupUploadLedger()

    private let fileURL: URL
    private let fileManager: FileManager
    private var entries: [String: Date]?

    init(fileManager: FileManager = .default, fileURL: URL? = nil) {
        self.fileManager = fileManager
        self.fileURL = fileURL ?? (fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory).appendingPathComponent("SolarSetupUploads.json")
    }

    func isUploaded(_ scope: SolarForecastSiteScope) -> Bool {
        load()[Self.key(scope)] != nil
    }

    func markUploaded(_ scope: SolarForecastSiteScope, at date: Date) throws {
        var current = load()
        current[Self.key(scope)] = date
        try save(current)
        entries = current
    }

    func removeAll() throws {
        entries = [:]
        guard fileManager.fileExists(atPath: fileURL.path) else { return }
        try fileManager.removeItem(at: fileURL)
    }

    /// An unreadable file counts as empty: the import is idempotent on the server, so a repeat is safe.
    private func load() -> [String: Date] {
        if let entries { return entries }
        let loaded = (try? Data(contentsOf: fileURL))
            .flatMap { try? JSONDecoder().decode([String: Date].self, from: $0) } ?? [:]
        entries = loaded
        return loaded
    }

    private func save(_ current: [String: Date]) throws {
        try fileManager.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(current).write(
            to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var protectedFile = fileURL
        try protectedFile.setResourceValues(values)
    }

    private static func key(_ scope: SolarForecastSiteScope) -> String {
        "\(scope.accountScopeID)|\(scope.siteID)"
    }
}
