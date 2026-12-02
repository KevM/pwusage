#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public struct EnergyFlowDay: Codable, Equatable, Sendable {
    /// Length of one flow slot in seconds (5 minutes).
    static let slotSeconds: TimeInterval = 300

    public let day: String
    public let dayStart: Date
    public let solarWh: [Float?]
    public let loadWh: [Float?]
    public let gridWh: [Float?]
    public let batteryWh: [Float?]
    public let batterySoc: [Float?]

    /// Converts a stored site-day record. `nil` when the record has no stored data for the day.
    public init?(record: SiteDayRecord) {
        guard record.status != .missing else { return nil }
        self.init(
            day: record.day,
            dayStart: record.dayStart,
            solarWh: record.solarWh.map { $0.map(Float.init) },
            loadWh: record.loadWh.map { $0.map(Float.init) },
            gridWh: record.gridWh.map { $0.map(Float.init) },
            batteryWh: record.batteryWh.map { $0.map(Float.init) },
            batterySoc: record.batterySoc.map { $0.map(Float.init) }
        )
    }

    public init(
        day: String,
        dayStart: Date,
        solarWh: [Float?],
        loadWh: [Float?],
        gridWh: [Float?],
        batteryWh: [Float?],
        batterySoc: [Float?]
    ) {
        self.day = day
        self.dayStart = dayStart
        self.solarWh = solarWh
        self.loadWh = loadWh
        self.gridWh = gridWh
        self.batteryWh = batteryWh
        self.batterySoc = batterySoc
    }

    /// Index of the last slot that holds any reading on any series, or `nil` when none does.
    var lastReadingSlot: Int? {
        let series = [solarWh, loadWh, gridWh, batteryWh]
        let maxCount = series.map(\.count).max() ?? 0
        return (0 ..< maxCount).last { slot in
            series.contains { slot < $0.count && $0[slot] != nil }
        }
    }

    /// End of the last slot with a reading; `nil` when no slot has one.
    public var lastReadingEnd: Date? {
        guard let slot = lastReadingSlot else { return nil }
        return dayStart.addingTimeInterval(Double(slot + 1) * Self.slotSeconds)
    }
}
