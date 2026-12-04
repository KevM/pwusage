import Foundation
import PWUsageCore

/// Last successful server result for an account and site, available before any network request.
struct SolarAnalysisStore {
    static let shared = SolarAnalysisStore()
    private let directory: URL

    init(directory: URL = URL.applicationSupportDirectory.appendingPathComponent("SolarAnalysis", isDirectory: true)) {
        self.directory = directory
    }

    func snapshot(for scope: SolarForecastSiteScope) -> SolarAnalysisSnapshot? {
        guard let data = try? Data(contentsOf: file(for: scope)) else { return nil }
        return try? SolarAnalysisSnapshot.decoder().decode(SolarAnalysisSnapshot.self, from: data)
    }

    func save(_ snapshot: SolarAnalysisSnapshot, for scope: SolarForecastSiteScope) throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        encoder.nonConformingFloatEncodingStrategy = .convertToString(
            positiveInfinity: "Infinity", negativeInfinity: "-Infinity", nan: "NaN"
        )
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
