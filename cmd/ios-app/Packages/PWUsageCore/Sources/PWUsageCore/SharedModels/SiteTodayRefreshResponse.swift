import Foundation

/// Request payload for `POST /api/site/[id]/days/today/refresh`.
public struct SiteTodayRefreshRequest: Encodable, Equatable, Sendable {
    public enum Mode: Equatable, Sendable {
        /// Automatic stale check: imports only when today is missing or stale.
        case automatic
        /// User-initiated pull-to-refresh: bypasses sample-timing latch, subject to cooldown and lease.
        case force
        /// Read-only follow-up while another import holds the lease.
        case checkOnly
    }

    public let mode: Mode
    /// Application-level revision from the previous response; skips payload reads when unchanged.
    public let knownEtag: String?

    public init(mode: Mode = .automatic, knownEtag: String? = nil) {
        self.mode = mode
        self.knownEtag = knownEtag
    }

    public static let automatic = Self(mode: .automatic)
    public static let force = Self(mode: .force)
    public static let checkOnly = Self(mode: .checkOnly)

    public static func automatic(knownEtag: String?) -> Self { Self(mode: .automatic, knownEtag: knownEtag) }
    public static func force(knownEtag: String?) -> Self { Self(mode: .force, knownEtag: knownEtag) }
    public static func checkOnly(knownEtag: String?) -> Self { Self(mode: .checkOnly, knownEtag: knownEtag) }

    private enum CodingKeys: String, CodingKey {
        case force
        case checkOnly
        case knownEtag
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch mode {
        case .automatic:
            break
        case .force:
            try container.encode(true, forKey: .force)
        case .checkOnly:
            try container.encode(true, forKey: .checkOnly)
        }
        if let knownEtag, !knownEtag.isEmpty {
            try container.encode(knownEtag, forKey: .knownEtag)
        }
    }
}

/// Wire contract for a `200 OK` response from `POST /api/site/[id]/days/today/refresh`.
public struct SiteTodayRefreshResponse: Decodable, Equatable, Sendable {
    public static let historyRefreshHeader = "X-PWUsage-History-Refresh"

    public let timeZone: TimeZone
    public let status: MobileLiveResponse.HistoryRefreshStatus
    public let unchanged: Bool
    public let day: SiteDayRecord?
    public let etag: String?

    public init(
        timeZone: TimeZone,
        status: MobileLiveResponse.HistoryRefreshStatus,
        unchanged: Bool = false,
        day: SiteDayRecord?,
        etag: String?
    ) {
        self.timeZone = timeZone
        self.status = status
        self.unchanged = unchanged
        self.day = day
        self.etag = etag
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case timeZone
        case status
        case unchanged
        case day
        case etag
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard try values.decode(Int.self, forKey: .version) == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .version,
                in: values,
                debugDescription: "Unsupported version"
            )
        }
        let zoneIdentifier = try values.decode(String.self, forKey: .timeZone)
        guard let timeZone = TimeZone(identifier: zoneIdentifier) else {
            throw DecodingError.dataCorruptedError(
                forKey: .timeZone,
                in: values,
                debugDescription: "Invalid time zone"
            )
        }
        let status = try values.decode(MobileLiveResponse.HistoryRefreshStatus.self, forKey: .status)
        let unchanged = try values.decodeIfPresent(Bool.self, forKey: .unchanged) ?? false
        let day = try values.decodeIfPresent(SiteDayRecord.self, forKey: .day)
        if let day, !SiteDayRecord.slotsMatchDays([day], timeZone: timeZone) {
            throw DecodingError.dataCorruptedError(
                forKey: .day,
                in: values,
                debugDescription: "Day slot count must match the site-local day duration"
            )
        }
        self.timeZone = timeZone
        self.status = status
        self.unchanged = unchanged
        self.day = day
        etag = try values.decodeIfPresent(String.self, forKey: .etag)
    }
}
