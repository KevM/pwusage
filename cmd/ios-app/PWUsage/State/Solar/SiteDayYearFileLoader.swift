import CryptoKit
import Foundation
import os
import PWUsageCore

/// The site-local dates the server's current year files hold, by year, and where history starts.
struct SiteDayYearCoverage: Equatable, Sendable {
    static let none = SiteDayYearCoverage(historyStart: nil, days: [:])

    let historyStart: String?
    let days: [Int: Set<String>]

    func isCoveredYear(_ year: Int) -> Bool { days[year] != nil }

    /// Whether a current year file holds `day` (`YYYY-MM-DD`).
    func covers(_ day: String) -> Bool {
        guard let year = Int(day.prefix(4)) else { return false }
        return days[year]?.contains(day) == true
    }
}

/// Brings the server's settled-year day files into `SolarHistoryStore`: one manifest read, then a
/// download of each year whose version the phone has not merged yet. A file is merged only after
/// its size and SHA-256 match the manifest; a year that fails is left to the fills.
struct SiteDayYearFileLoader: Sendable {
    private static let log = Logger(subsystem: "fm.rodeo.pwusage", category: "day-year-files")

    let api: any SiteDayYearFilesAPI
    let history: SolarHistoryStore

    func load(scope: SolarForecastSiteScope) async throws -> SiteDayYearCoverage {
        // Sign-out clears the store; anything downloaded for the old session must not land after it.
        let token = await history.generationToken(scope: scope)
        let manifest = try await api.fetchDayYearFiles(siteID: scope.siteID)
        var marks = try await history.yearFileMarks(scope: scope)
        for entry in manifest.years where marks[entry.year]?.version != entry.version {
            try Task.checkCancellation()
            do {
                let file = try await download(entry)
                try Task.checkCancellation()
                try await history.mergeYearFile(file, version: entry.version, scope: scope, token: token)
                marks[entry.year] = SolarHistoryYearFileMark(version: entry.version, file: file)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                let reason = String(describing: error)
                Self.log.error("Year file \(entry.year, privacy: .public) skipped: \(reason, privacy: .public)")
            }
        }
        var covered: [Int: Set<String>] = [:]
        for entry in manifest.years {
            guard let mark = marks[entry.year], mark.version == entry.version else { continue }
            covered[entry.year] = Set(mark.days)
        }
        return SiteDayYearCoverage(historyStart: manifest.historyStart, days: covered)
    }

    private func download(_ entry: SiteDayYearFileEntry) async throws -> SiteDayYearFile {
        let data = try await api.downloadDayYearFile(entry)
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard data.count == entry.bytes, digest == entry.sha256 else { throw SiteDayYearFileError.checksumMismatch }
        let file = try MobileContractDecoder.make().decode(SiteDayYearFile.self, from: Gzip.decompress(data))
        guard file.year == entry.year else { throw SiteDayYearFileError.wrongYear }
        return file
    }
}

enum SiteDayYearFileError: Error, Equatable {
    case checksumMismatch
    case wrongYear
}
