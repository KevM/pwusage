import Foundation

/// A normalized power sparkline ready to draw behind a metric tile. Values sit in `0 ... 1`,
/// scaled against the series' peak (with a floor so low-wattage noise stays visually quiet).
public struct PowerSparkline: Equatable, Sendable {
    /// Readings at or below 50 W match the app's idle threshold and produce no sparkline.
    public static let noiseFloorKw: Double = 0.05
    /// Minimum vertical scale in kW so small flows sit low rather than filling the tile.
    public static let minimumScaleKw: Double = 0.5

    public let values: [Double]

    public init?(kilowatts: [Double]) {
        guard kilowatts.count >= 2 else { return nil }
        let magnitudes = kilowatts.map { $0.isFinite ? abs($0) : 0 }
        let peak = magnitudes.max() ?? 0
        guard peak > Self.noiseFloorKw else { return nil }
        let scale = max(peak, Self.minimumScaleKw)
        values = magnitudes.map { min(max($0 / scale, 0), 1) }
    }

    public init?(normalizedValues: [Double]) {
        guard normalizedValues.count >= 2 else { return nil }
        values = normalizedValues.map { value in
            value.isFinite ? min(max(value, 0), 1) : 0
        }
    }
}

/// Power sparklines for the four energy sources (solar, home, grid, battery), derived from
/// today's 5-minute flow slots for either the recent live window or the full day so far.
public struct PowerSparklines: Equatable, Sendable {
    /// Three hours of 5-minute slots for the Live power card.
    public static let defaultRecentWindowSlots = 36
    /// Maximum plotted points for a full day-so-far sparkline so long days stay smooth in a tile.
    public static let defaultDayMaxPoints = 48
    private static let slotSeconds: TimeInterval = 300

    public static let empty = Self(solar: nil, home: nil, grid: nil, battery: nil)

    public let solar: PowerSparkline?
    public let home: PowerSparkline?
    public let grid: PowerSparkline?
    public let battery: PowerSparkline?

    public init(
        solar: PowerSparkline?,
        home: PowerSparkline?,
        grid: PowerSparkline?,
        battery: PowerSparkline?
    ) {
        self.solar = solar
        self.home = home
        self.grid = grid
        self.battery = battery
    }

    /// Recent window ending at the latest recorded slot, optionally terminated with the live reading.
    public static func recent(
        day: EnergyFlowDay,
        live: MobileLiveResponse.Live? = nil,
        liveAt: Date? = nil,
        windowSlots: Int = defaultRecentWindowSlots
    ) -> Self {
        guard let lastReading = lastReadingSlot(in: day) else { return .empty }
        let startSlot = max(0, lastReading - max(1, windowSlots) + 1)
        let lastSlotStart = day.dayStart.addingTimeInterval(Double(lastReading) * slotSeconds)
        let trailingLive = (live != nil && liveAt.map { $0 > lastSlotStart } == true) ? live : nil

        let range = startSlot ... lastReading
        return Self(
            solar: sparkline(day.solarWh, range: range, liveWatts: trailingLive?.solarPower),
            home: sparkline(day.loadWh, range: range, liveWatts: trailingLive?.loadPower),
            grid: sparkline(day.gridWh, range: range, liveWatts: trailingLive?.gridPower),
            battery: sparkline(day.batteryWh, range: range, liveWatts: trailingLive?.batteryPower)
        )
    }

    /// Isolated full-day curve from midnight through the latest recorded slot, downsampled for tile width.
    public static func daySoFar(
        day: EnergyFlowDay,
        maxPoints: Int = defaultDayMaxPoints
    ) -> Self {
        guard let lastReading = lastReadingSlot(in: day) else { return .empty }
        let range = 0 ... lastReading
        return Self(
            solar: sparkline(day.solarWh, range: range, maxPoints: maxPoints),
            home: sparkline(day.loadWh, range: range, maxPoints: maxPoints),
            grid: sparkline(day.gridWh, range: range, maxPoints: maxPoints),
            battery: sparkline(day.batteryWh, range: range, maxPoints: maxPoints)
        )
    }

    /// Today's battery state-of-charge curve on a fixed `0 ... 100%` scale, optionally terminated
    /// with the current validated charge when newer than the last recorded slot.
    public static func batteryCharge(
        day: EnergyFlowDay,
        currentCharge: Double? = nil,
        currentChargeAt: Date? = nil,
        maxPoints: Int = defaultDayMaxPoints
    ) -> PowerSparkline? {
        guard let lastSlot = day.batterySoc.indices.last(where: { day.batterySoc[$0] != nil }) else {
            return nil
        }
        var fractions: [Double] = []
        fractions.reserveCapacity(lastSlot + 2)
        for slot in 0 ... lastSlot {
            if let percent = day.batterySoc[slot], percent.isFinite, (0 ... 100).contains(percent) {
                fractions.append(Double(percent) / 100)
            }
        }
        let lastSlotStart = day.dayStart.addingTimeInterval(Double(lastSlot) * slotSeconds)
        if let currentCharge, currentCharge.isFinite, (0 ... 100).contains(currentCharge),
           let currentChargeAt, currentChargeAt > lastSlotStart {
            fractions.append(currentCharge / 100)
        }
        return PowerSparkline(normalizedValues: downsample(fractions, maxPoints: maxPoints))
    }

    private static func lastReadingSlot(in day: EnergyFlowDay) -> Int? {
        let series = [day.solarWh, day.loadWh, day.gridWh, day.batteryWh]
        let maxCount = series.map(\.count).max() ?? 0
        return (0 ..< maxCount).last { slot in
            series.contains { slot < $0.count && $0[slot] != nil }
        }
    }

    private static func sparkline(
        _ slots: [Float?],
        range: ClosedRange<Int>,
        liveWatts: Double? = nil,
        maxPoints: Int? = nil
    ) -> PowerSparkline? {
        var magnitudes: [Double] = []
        magnitudes.reserveCapacity(range.count + (liveWatts == nil ? 0 : 1))
        for slot in range where slot < slots.count {
            if let wattHours = slots[slot] {
                magnitudes.append(abs(Double(wattHours)) * 12 / 1000)
            }
        }
        if let liveWatts {
            magnitudes.append(abs(liveWatts) / 1000)
        }
        let sampled = maxPoints.map { downsample(magnitudes, maxPoints: $0) } ?? magnitudes
        return PowerSparkline(kilowatts: sampled)
    }

    private static func downsample(_ values: [Double], maxPoints: Int) -> [Double] {
        guard maxPoints >= 2, values.count > maxPoints else { return values }
        let count = values.count
        return (0 ..< maxPoints).map { bucket in
            let start = bucket * count / maxPoints
            let end = max(start + 1, (bucket + 1) * count / maxPoints)
            let slice = values[start ..< end]
            return slice.reduce(0, +) / Double(slice.count)
        }
    }
}
