import Foundation
import PWUsageCore

/// A settled year merged from the server's year file: its version and the dates it settled.
struct SolarHistoryYearFileMark: Codable, Equatable, Sendable {
    let version: String
    /// Only `final` days: the server still retries a day that is not (an empty day after Tesla
    /// re-authorization, say), so deep history must keep filling it.
    let days: [String]

    init(version: String, days: [String]) {
        self.version = version
        self.days = days
    }

    init(version: String, file: SiteDayYearFile) {
        self.init(version: version, days: file.days.filter(\.final).map(\.day))
    }
}

/// Settled-year day files (`GET /api/site/{id}/days/years`). Their days merge like a fill's, never
/// moving the `changedSince` watermark. Which version of each year was merged is kept in its own
/// small file beside the site's state, so a sync saving the state it loaded earlier cannot drop it.
extension SolarHistoryStore {
    /// Years merged from year files, by year.
    func yearFileMarks(scope: SolarForecastSiteScope) throws -> [Int: SolarHistoryYearFileMark] {
        let url = yearFileMarksURL(scope)
        guard FileManager.default.fileExists(atPath: url.path) else { return [:] }
        return try JSONDecoder().decode([Int: SolarHistoryYearFileMark].self, from: Data(contentsOf: url))
    }

    /// Keep a verified year file's days and remember its version.
    func mergeYearFile(_ file: SiteDayYearFile, version: String, scope: SolarForecastSiteScope) throws {
        var state = try load(scope)
        state.timeZone = state.timeZone ?? file.timeZone.identifier
        state.isEnabled = true
        _ = store(days: file.days, in: &state, maximumFetchedAt: nil)
        try save(state, scope: scope)
        if activeSyncs[scope] != nil { lateDays[scope, default: []].append(contentsOf: file.days) }
        var marks = try yearFileMarks(scope: scope)
        marks[file.year] = SolarHistoryYearFileMark(version: version, file: file)
        try JSONEncoder().encode(marks).write(
            to: yearFileMarksURL(scope), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
