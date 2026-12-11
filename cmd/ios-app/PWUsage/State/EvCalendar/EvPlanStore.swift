import Foundation
import PWUsageCore

/// The last charging plan and trip list for an account's home, available before any network request.
/// Holds only an `EvPlanSnapshot`: no distances, coordinates or per-trip kWh ever reach the disk.
struct EvPlanStore {
    static let shared = EvPlanStore()
    private let directory: URL

    init(directory: URL = URL.applicationSupportDirectory.appendingPathComponent("EvPlans", isDirectory: true)) {
        self.directory = directory
    }

    func snapshot(for scope: SolarForecastSiteScope) -> EvPlanSnapshot? {
        guard let data = try? Data(contentsOf: file(for: scope)) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try? decoder.decode(EvPlanSnapshot.self, from: data)
    }

    func save(_ snapshot: EvPlanSnapshot, for scope: SolarForecastSiteScope) throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try excludeFromBackup(directory)
        let url = file(for: scope)
        try encoder.encode(snapshot).write(to: url, options: [.atomic, .completeFileProtection])
        try excludeFromBackup(url)
    }

    func remove(for scope: SolarForecastSiteScope) throws {
        let url = file(for: scope)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }

    func removeAll() throws {
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }

    private func excludeFromBackup(_ url: URL) throws {
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var protectedURL = url
        try protectedURL.setResourceValues(values)
    }

    private func file(for scope: SolarForecastSiteScope) -> URL {
        directory.appendingPathComponent(scope.storageHash).appendingPathExtension("json")
    }
}
