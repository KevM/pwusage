import Foundation

/// One `POST /api/site/{id}/days` answer: the server asked Tesla for the slice's missing days
/// and returns what it now stores for them.
public struct SiteDaysFill: Decodable, Equatable, Sendable {
    public enum Status: String, Decodable, Equatable, Sendable {
        /// Every day of the slice is stored or settled: the slice need not be asked for again.
        case complete
        /// The server's budget ran out; asking again continues where it stopped.
        case partial
        /// Another import holds the site's lock.
        case busy
    }

    public let timeZone: TimeZone
    public let status: Status
    /// The first site-local day that can hold data (installation or the backfill boundary).
    public let historyStart: String
    public let days: [SiteDayRecord]

    public init(timeZone: TimeZone, status: Status, historyStart: String, days: [SiteDayRecord]) {
        self.timeZone = timeZone
        self.status = status
        self.historyStart = historyStart
        self.days = days
    }

    private enum CodingKeys: String, CodingKey { case version, timeZone, status, historyStart, days }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard try values.decode(Int.self, forKey: .version) == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .version, in: values, debugDescription: "Unsupported version")
        }
        guard let timeZone = try TimeZone(identifier: values.decode(String.self, forKey: .timeZone)) else {
            throw DecodingError.dataCorruptedError(
                forKey: .timeZone, in: values, debugDescription: "Invalid time zone")
        }
        let days = try values.decode([SiteDayRecord].self, forKey: .days)
        guard SiteDayRecord.slotsMatchDays(days, timeZone: timeZone) else {
            throw DecodingError.dataCorruptedError(
                forKey: .days, in: values, debugDescription: "Day slot count must match the site-local day duration")
        }
        self.timeZone = timeZone
        status = try values.decode(Status.self, forKey: .status)
        historyStart = try values.decode(String.self, forKey: .historyStart)
        self.days = days
    }
}

/// Fill failures the caller schedules around instead of treating as a failed import.
public enum SiteDaysFillError: Error, Equatable {
    /// Tesla is limiting requests until `retryAt`. `isFallback` when Tesla named no wait.
    case rateLimited(retryAt: Date, isFallback: Bool)
    /// The account's Tesla token refresh is backing off until `retryAt`.
    case teslaUnavailable(retryAt: Date)
    /// The Tesla connection must be renewed before history can be imported.
    case teslaReconnectRequired

    /// Wait assumed when a throttle names no deadline (mirrors the server's fallback).
    public static let fallbackWait: TimeInterval = 60
}

public protocol SiteDaysFillAPI: Sendable {
    /// Ask the server to fill complete site-local days `[from, from + days)`, `days` 1...92.
    func fillSiteDays(siteID: String, from: String, days: Int) async throws -> SiteDaysFill
}
