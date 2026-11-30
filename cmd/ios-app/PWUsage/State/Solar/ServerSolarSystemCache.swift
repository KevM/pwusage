import CryptoKit
import Foundation
import PWUsageCore

/// The server's solar-system body, kept per account and site so the app can read it offline and
/// send its `ETag` back. One file per scope: `ServerSolarSystem/<sha256(account|site)>.json`.
actor ServerSolarSystemCache {
    struct Entry: Codable, Equatable, Sendable {
        /// The response bytes exactly as the server sent them.
        let body: Data
        let etag: String?
        let fetchedAt: Date
    }

    private let directory: URL
    private let fileManager: FileManager
    private var memory: [SolarForecastSiteScope: Entry] = [:]

    /// `seed` fills the in-memory copy at once, for the demo, which has no server to ask.
    init(fileManager: FileManager = .default, directory: URL? = nil, seed: [SolarForecastSiteScope: Entry] = [:]) {
        memory = seed
        self.fileManager = fileManager
        self.directory = directory ?? (fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory).appendingPathComponent("ServerSolarSystem", isDirectory: true)
    }

    /// An unreadable file counts as no entry: the next refresh rewrites it.
    func entry(scope: SolarForecastSiteScope) -> Entry? {
        if let entry = memory[scope] { return entry }
        guard let data = try? Data(contentsOf: fileURL(scope)),
              let entry = try? JSONDecoder().decode(Entry.self, from: data) else { return nil }
        memory[scope] = entry
        return entry
    }

    func store(_ entry: Entry, scope: SolarForecastSiteScope) throws {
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
        try JSONEncoder().encode(entry).write(
            to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
        // Atomic replacement has committed. Keep memory aligned with disk even if the metadata below fails.
        memory[scope] = entry
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: url.path
        )
        var fileValues = URLResourceValues()
        fileValues.isExcludedFromBackup = true
        var protectedFile = url
        try protectedFile.setResourceValues(fileValues)
    }

    /// Marks the entry fresh without touching its body, but only while it still carries `etag`: a
    /// newer body that landed meanwhile must not be overwritten by an older answer.
    @discardableResult
    func touch(scope: SolarForecastSiteScope, ifEtag etag: String?, at date: Date) throws -> Bool {
        guard let current = entry(scope: scope), current.etag == etag else { return false }
        try store(Entry(body: current.body, etag: current.etag, fetchedAt: date), scope: scope)
        return true
    }

    func remove(scope: SolarForecastSiteScope) throws {
        memory[scope] = nil
        try? fileManager.removeItem(at: fileURL(scope))
    }

    func removeAll() throws {
        memory.removeAll()
        guard fileManager.fileExists(atPath: directory.path) else { return }
        try fileManager.removeItem(at: directory)
    }

    private func fileURL(_ scope: SolarForecastSiteScope) -> URL {
        let key = "\(scope.accountScopeID)|\(scope.siteID)"
        let hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent("\(hash).json")
    }
}
