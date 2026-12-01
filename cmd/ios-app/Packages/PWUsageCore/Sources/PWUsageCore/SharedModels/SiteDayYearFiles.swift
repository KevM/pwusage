import Foundation

/// `GET /api/site/{id}/days/years`: the site's settled years as downloadable day files. The server
/// half is `cmd/next-app/src/lib/day-year-files-contract.ts`; change both in the same PR.
public struct SiteDayYearFilesManifest: Decodable, Equatable, Sendable {
    public let timeZone: TimeZone
    /// The first site-local day that can hold data.
    public let historyStart: String
    public let expiresAt: Date
    public let years: [SiteDayYearFileEntry]

    public init(timeZone: TimeZone, historyStart: String, expiresAt: Date, years: [SiteDayYearFileEntry]) {
        self.timeZone = timeZone
        self.historyStart = historyStart
        self.expiresAt = expiresAt
        self.years = years
    }

    private enum CodingKeys: String, CodingKey { case version, timeZone, historyStart, expiresAt, years }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard try values.decode(Int.self, forKey: .version) == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .version, in: values, debugDescription: "Unsupported version")
        }
        guard let zone = try TimeZone(identifier: values.decode(String.self, forKey: .timeZone)) else {
            throw DecodingError.dataCorruptedError(
                forKey: .timeZone, in: values, debugDescription: "Invalid time zone")
        }
        timeZone = zone
        historyStart = try values.decode(String.self, forKey: .historyStart)
        expiresAt = try values.decode(Date.self, forKey: .expiresAt)
        years = try values.decode([SiteDayYearFileEntry].self, forKey: .years)
    }
}

/// One downloadable year in a `SiteDayYearFilesManifest`.
public struct SiteDayYearFileEntry: Decodable, Equatable, Sendable {
    public let year: Int
    /// Changes whenever any day of the year changes.
    public let version: String
    /// SHA-256 (lowercase hex) of the downloaded gzip bytes.
    public let sha256: String
    public let bytes: Int
    /// Stored days in the file.
    public let days: Int
    /// A presigned link: download it without credentials before `expiresAt`.
    public let url: URL

    public init(year: Int, version: String, sha256: String, bytes: Int, days: Int, url: URL) {
        self.year = year
        self.version = version
        self.sha256 = sha256
        self.bytes = bytes
        self.days = days
        self.url = url
    }

    private enum CodingKeys: String, CodingKey { case year, version, sha256, bytes, days, url }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        year = try values.decode(Int.self, forKey: .year)
        version = try values.decode(String.self, forKey: .version)
        sha256 = try values.decode(String.self, forKey: .sha256)
        bytes = try values.decode(Int.self, forKey: .bytes)
        days = try values.decode(Int.self, forKey: .days)
        url = try values.decode(URL.self, forKey: .url)
        guard url.scheme == "https" else {
            throw DecodingError.dataCorruptedError(
                forKey: .url, in: values, debugDescription: "Year file links must be https")
        }
    }
}

/// One year file's body after inflating: the stored days `/days` serves for that site-local year,
/// oldest first. A date it lacks has no stored record on the server.
public struct SiteDayYearFile: Decodable, Equatable, Sendable {
    public let timeZone: TimeZone
    public let year: Int
    public let days: [SiteDayRecord]

    public init(timeZone: TimeZone, year: Int, days: [SiteDayRecord]) {
        self.timeZone = timeZone
        self.year = year
        self.days = days
    }

    private enum CodingKeys: String, CodingKey { case version, timeZone, year, days }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard try values.decode(Int.self, forKey: .version) == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .version, in: values, debugDescription: "Unsupported version")
        }
        guard let zone = try TimeZone(identifier: values.decode(String.self, forKey: .timeZone)) else {
            throw DecodingError.dataCorruptedError(
                forKey: .timeZone, in: values, debugDescription: "Invalid time zone")
        }
        let year = try values.decode(Int.self, forKey: .year)
        let days = try values.decode([SiteDayRecord].self, forKey: .days)
        let prefix = "\(year)-"
        guard days.allSatisfy({ $0.status != .missing && $0.day.hasPrefix(prefix) }),
              SiteDayRecord.slotsMatchDays(days, timeZone: zone) else {
            throw DecodingError.dataCorruptedError(
                forKey: .days, in: values, debugDescription: "Year file days must be stored days of its year")
        }
        timeZone = zone
        self.year = year
        self.days = days
    }
}

public protocol SiteDayYearFilesAPI: Sendable {
    /// The site's downloadable settled years.
    func fetchDayYearFiles(siteID: String) async throws -> SiteDayYearFilesManifest
    /// The file's raw (gzip) bytes from its signed link, sent without credentials.
    func downloadDayYearFile(_ entry: SiteDayYearFileEntry) async throws -> Data
}
