import Foundation

public struct SiteDaysResponse: Decodable, Equatable, Sendable {
    public let timeZone: TimeZone
    public let days: [SiteDayRecord]
    public let nextFrom: String?

    public init(timeZone: TimeZone, days: [SiteDayRecord], nextFrom: String? = nil) {
        self.timeZone = timeZone
        self.days = days
        self.nextFrom = nextFrom
    }

    private enum CodingKeys: String, CodingKey { case version, timeZone, days, nextFrom }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard try values.decode(Int.self, forKey: .version) == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .version, in: values, debugDescription: "Unsupported version")
        }
        let zone = try values.decode(String.self, forKey: .timeZone)
        guard let timeZone = TimeZone(identifier: zone) else {
            throw DecodingError.dataCorruptedError(
                forKey: .timeZone, in: values, debugDescription: "Invalid time zone")
        }
        let days = try values.decode([SiteDayRecord].self, forKey: .days)
        guard SiteDayRecord.slotsMatchDays(days, timeZone: timeZone) else {
            throw DecodingError.dataCorruptedError(
                forKey: .days, in: values, debugDescription: "Day slot count must match the site-local day duration")
        }
        self.timeZone = timeZone
        self.days = days
        nextFrom = try values.decodeIfPresent(String.self, forKey: .nextFrom)
    }
}

public struct SiteDayRecord: Codable, Equatable, Sendable {
    public enum Status: String, Codable, Equatable, Sendable {
        case open, complete, gapped, empty
        /// No stored record for the date: it carries no series and no totals.
        case missing
    }

    public let day: String
    public let dayStart: Date
    public let status: Status
    public let final: Bool
    public let fetchedAt: Date?
    public let totals: DayEnergyTotals?
    public let solarWh: [Double?]
    public let loadWh: [Double?]
    public let gridWh: [Double?]
    public let batteryWh: [Double?]
    public let batterySoc: [Double?]

    public init(
        day: String,
        dayStart: Date,
        status: Status,
        final: Bool = false,
        fetchedAt: Date?,
        totals: DayEnergyTotals? = nil,
        solarWh: [Double?],
        loadWh: [Double?]? = nil,
        gridWh: [Double?]? = nil,
        batteryWh: [Double?]? = nil,
        batterySoc: [Double?]? = nil
    ) {
        self.day = day
        self.dayStart = dayStart
        self.status = status
        self.final = final
        self.fetchedAt = fetchedAt
        self.totals = totals
        self.solarWh = solarWh
        self.loadWh = loadWh ?? Array(repeating: nil, count: solarWh.count)
        self.gridWh = gridWh ?? Array(repeating: nil, count: solarWh.count)
        self.batteryWh = batteryWh ?? Array(repeating: nil, count: solarWh.count)
        self.batterySoc = batterySoc ?? Array(repeating: nil, count: solarWh.count)
    }

    private enum CodingKeys: String, CodingKey {
        case day, dayStart, status, final, fetchedAt, totals, solarWh, loadWh, gridWh, batteryWh, batterySoc
    }

    /// Whether every day holds one 5-minute slot per slot of its site-local day (276/288/300 with DST).
    public static func slotsMatchDays(_ days: [SiteDayRecord], timeZone: TimeZone) -> Bool {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return days.allSatisfy { day in
            guard day.status != .missing else { return true }
            guard let duration = calendar.dateInterval(of: .day, for: day.dayStart)?.duration else {
                return false
            }
            let expected = Double(day.solarWh.count) * 300
            return duration == expected
                && day.loadWh.count == day.solarWh.count
                && day.gridWh.count == day.solarWh.count
                && day.batteryWh.count == day.solarWh.count
                && day.batterySoc.count == day.solarWh.count
        }
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        day = try values.decode(String.self, forKey: .day)
        dayStart = try values.decode(Date.self, forKey: .dayStart)
        status = try values.decode(Status.self, forKey: .status)
        final = try values.decodeIfPresent(Bool.self, forKey: .final) ?? false
        fetchedAt = try values.decodeIfPresent(Date.self, forKey: .fetchedAt)
        totals = try values.decodeIfPresent(DayEnergyTotals.self, forKey: .totals)
        guard status != .missing else {
            solarWh = []
            loadWh = []
            gridWh = []
            batteryWh = []
            batterySoc = []
            return
        }
        solarWh = try Self.decodeSeries(from: values, key: .solarWh)
        loadWh = try Self.decodeSeries(from: values, key: .loadWh)
        gridWh = try Self.decodeSeries(from: values, key: .gridWh)
        batteryWh = try Self.decodeSeries(from: values, key: .batteryWh)
        batterySoc = try Self.decodeSeries(from: values, key: .batterySoc)
        guard loadWh.count == solarWh.count,
              gridWh.count == solarWh.count,
              batteryWh.count == solarWh.count,
              batterySoc.count == solarWh.count else {
            throw DecodingError.dataCorruptedError(
                forKey: .solarWh, in: values, debugDescription: "Flow series must match solar slot count")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(day, forKey: .day)
        try container.encode(dayStart, forKey: .dayStart)
        try container.encode(status, forKey: .status)
        try container.encode(final, forKey: .final)
        try container.encodeIfPresent(fetchedAt, forKey: .fetchedAt)
        try container.encodeIfPresent(totals, forKey: .totals)
        guard status != .missing else { return }
        try container.encode(solarWh, forKey: .solarWh)
        try container.encode(loadWh, forKey: .loadWh)
        try container.encode(gridWh, forKey: .gridWh)
        try container.encode(batteryWh, forKey: .batteryWh)
        try container.encode(batterySoc, forKey: .batterySoc)
    }

    private static func decodeSeries(
        from values: KeyedDecodingContainer<CodingKeys>,
        key: CodingKeys
    ) throws -> [Double?] {
        let series = try values.decode([Double?].self, forKey: key)
        guard series.compactMap(\.self).allSatisfy(\.isFinite) else {
            throw DecodingError.dataCorruptedError(
                forKey: key, in: values, debugDescription: "Invalid \(key.rawValue) slots")
        }
        return series
    }
}

public protocol SiteDaysAPI: Sendable {
    func fetchSiteDays(siteID: String, from: String, changedSince: Date?) async throws -> SiteDaysResponse
}
