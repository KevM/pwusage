import Foundation

/// A normalized power sparkline ready to draw behind a metric tile. Values sit in `0 ... 1`,
/// scaled against the series' peak (with a floor so low-wattage noise stays visually quiet).
public struct PowerSparkline: Equatable, Sendable {
    /// Readings at or below 50 W match the app's idle threshold and produce no sparkline.
    public static let noiseFloorKw: Double = 0.05
    /// Minimum vertical scale in kW so small flows sit low rather than filling the tile.
    public static let minimumScaleKw: Double = 0.5

    public let values: [Double]
    /// Optional reference curve (such as the solar forecast) on the same Y scale across the full tile width.
    public let reference: [Double]?
    /// Fraction of the horizontal width (`0 ... 1`) covered by `values` when `reference` extends further.
    public let valuesSpan: Double

    public init?(
        kilowatts: [Double],
        referenceKilowatts: [Double]? = nil,
        valuesSpan: Double = 1
    ) {
        let magnitudes = kilowatts.map { $0.isFinite ? abs($0) : 0 }
        let refMagnitudes = referenceKilowatts?.map { $0.isFinite ? max($0, 0) : 0 }
        let hasValues = magnitudes.count >= 2
        let hasReference = (refMagnitudes?.count ?? 0) >= 2
        guard hasValues || hasReference else { return nil }

        let peak = max(magnitudes.max() ?? 0, refMagnitudes?.max() ?? 0)
        guard peak > Self.noiseFloorKw else { return nil }
        let scale = max(peak, Self.minimumScaleKw)

        values = hasValues ? magnitudes.map { min(max($0 / scale, 0), 1) } : []
        if let refMagnitudes, hasReference, (refMagnitudes.max() ?? 0) > Self.noiseFloorKw {
            reference = refMagnitudes.map { min(max($0 / scale, 0), 1) }
        } else {
            reference = nil
        }
        self.valuesSpan = min(max(valuesSpan, 0), 1)
    }

    public init?(normalizedValues: [Double]) {
        guard normalizedValues.count >= 2 else { return nil }
        values = normalizedValues.map { value in
            value.isFinite ? min(max(value, 0), 1) : 0
        }
        reference = nil
        valuesSpan = 1
    }
}

/// Power sparklines for the four energy sources (solar, home, grid, battery), derived from
/// today's 5-minute flow slots for either the recent live window or the full day so far.
public struct PowerSparklines: Equatable, Sendable {
    /// Three hours of 5-minute slots for the Live power card.
    public static let defaultRecentWindowSlots = 36
    /// Maximum plotted points for a full day-so-far sparkline so long days stay smooth in a tile.
    public static let defaultDayMaxPoints = 48
    private static let slotSeconds = EnergyFlowDay.slotSeconds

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

    /// Recent window ending at the latest recorded slot, optionally terminated with the live reading
    /// and overlaid with the solar forecast across the same window.
    public static func recent(
        day: EnergyFlowDay,
        live: MobileLivePowerResponse.Live? = nil,
        liveAt: Date? = nil,
        solarForecast: [SolarForecastInterval] = [],
        windowSlots: Int = defaultRecentWindowSlots
    ) -> Self {
        guard let lastReading = day.lastReadingSlot else { return .empty }
        let startSlot = max(0, lastReading - max(1, windowSlots) + 1)
        let lastSlotStart = day.dayStart.addingTimeInterval(Double(lastReading) * slotSeconds)
        let trailingLive = (live != nil && liveAt.map { $0 > lastSlotStart } == true) ? live : nil
        let range = startSlot ... lastReading

        return Self(
            solar: recentSolarSparkline(
                day: day, range: range, liveWatts: trailingLive?.solarPower,
                liveAt: trailingLive == nil ? nil : liveAt, forecast: solarForecast
            ),
            home: sparkline(day.loadWh, range: range, liveWatts: trailingLive?.loadPower),
            grid: sparkline(day.gridWh, range: range, liveWatts: trailingLive?.gridPower),
            battery: sparkline(day.batteryWh, range: range, liveWatts: trailingLive?.batteryPower)
        )
    }

    /// Isolated full-day curve from midnight through the latest recorded slot, downsampled for tile width.
    /// When `solarForecast` covers today, the solar tile extends to sunset with a dotted forecast overlay.
    public static func daySoFar(
        day: EnergyFlowDay,
        solarForecast: [SolarForecastInterval] = [],
        maxPoints: Int = defaultDayMaxPoints
    ) -> Self {
        guard let lastReading = day.lastReadingSlot else { return .empty }
        let range = 0 ... lastReading
        return Self(
            solar: daySolarSparkline(day: day, lastReading: lastReading, forecast: solarForecast, maxPoints: maxPoints),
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

    public static func recent(
        day: SiteDayRecord,
        live: MobileLivePowerResponse.Live? = nil,
        liveAt: Date? = nil,
        solarForecast: [SolarForecastInterval] = [],
        windowSlots: Int = defaultRecentWindowSlots
    ) -> Self {
        guard let flowDay = EnergyFlowDay(record: day) else { return .empty }
        return recent(
            day: flowDay,
            live: live,
            liveAt: liveAt,
            solarForecast: solarForecast,
            windowSlots: windowSlots
        )
    }

    public static func daySoFar(
        day: SiteDayRecord,
        solarForecast: [SolarForecastInterval] = [],
        maxPoints: Int = defaultDayMaxPoints
    ) -> Self {
        guard let flowDay = EnergyFlowDay(record: day) else { return .empty }
        return daySoFar(day: flowDay, solarForecast: solarForecast, maxPoints: maxPoints)
    }

    public static func batteryCharge(
        day: SiteDayRecord,
        currentCharge: Double? = nil,
        currentChargeAt: Date? = nil,
        maxPoints: Int = defaultDayMaxPoints
    ) -> PowerSparkline? {
        guard let flowDay = EnergyFlowDay(record: day) else { return nil }
        return batteryCharge(
            day: flowDay,
            currentCharge: currentCharge,
            currentChargeAt: currentChargeAt,
            maxPoints: maxPoints
        )
    }

    private static func recentSolarSparkline(
        day: EnergyFlowDay,
        range: ClosedRange<Int>,
        liveWatts: Double?,
        liveAt: Date?,
        forecast: [SolarForecastInterval]
    ) -> PowerSparkline? {
        let actuals = magnitudes(day.solarWh, range: range, liveWatts: liveWatts)
        guard !forecast.isEmpty else { return PowerSparkline(kilowatts: actuals) }
        var forecastSamples = range.map { slot in
            forecastKw(at: day.dayStart.addingTimeInterval(Double(slot) * slotSeconds), in: forecast)
        }
        if let liveAt {
            forecastSamples.append(forecastKw(at: liveAt, in: forecast))
        }
        return PowerSparkline(kilowatts: actuals, referenceKilowatts: forecastSamples)
    }

    private static func daySolarSparkline(
        day: EnergyFlowDay,
        lastReading: Int,
        forecast: [SolarForecastInterval],
        maxPoints: Int
    ) -> PowerSparkline? {
        let range = 0 ... lastReading
        let dayEnd = day.dayStart.addingTimeInterval(86_400)
        let productiveEnd = forecast
            .filter {
                $0.powerKw > PowerSparkline.noiseFloorKw
                    && $0.periodStart < dayEnd
                    && $0.periodEnd > day.dayStart
            }
            .map { min($0.periodEnd, dayEnd) }
            .max()
        guard let productiveEnd else {
            return sparkline(day.solarWh, range: range, maxPoints: maxPoints)
        }

        let actualEnd = day.dayStart.addingTimeInterval(Double(lastReading + 1) * slotSeconds)
        let axisEnd = min(dayEnd, max(actualEnd, productiveEnd))
        let totalDuration = max(slotSeconds, axisEnd.timeIntervalSince(day.dayStart))
        let totalSlots = max(2, Int((totalDuration / slotSeconds).rounded()))
        let span = min(max(actualEnd.timeIntervalSince(day.dayStart) / totalDuration, 0), 1)

        let forecastSeries = (0 ..< totalSlots).map { slot in
            forecastKw(at: day.dayStart.addingTimeInterval(Double(slot) * slotSeconds), in: forecast)
        }
        let actualBudget = max(2, Int((Double(maxPoints) * span).rounded()))
        let actualSampled = downsample(magnitudes(day.solarWh, range: range), maxPoints: actualBudget)
        let forecastSampled = downsample(forecastSeries, maxPoints: maxPoints)
        return PowerSparkline(
            kilowatts: actualSampled,
            referenceKilowatts: forecastSampled,
            valuesSpan: span
        )
    }

    private static func forecastKw(at time: Date, in intervals: [SolarForecastInterval]) -> Double {
        let value = intervals.last { $0.periodStart <= time && time < $0.periodEnd }?.powerKw ?? 0
        return value.isFinite ? max(value, 0) : 0
    }

    private static func magnitudes(
        _ slots: [Float?],
        range: ClosedRange<Int>,
        liveWatts: Double? = nil
    ) -> [Double] {
        var result: [Double] = []
        result.reserveCapacity(range.count + (liveWatts == nil ? 0 : 1))
        for slot in range where slot < slots.count {
            if let wattHours = slots[slot] {
                result.append(abs(Double(wattHours)) * 12 / 1000)
            }
        }
        if let liveWatts {
            result.append(abs(liveWatts) / 1000)
        }
        return result
    }

    private static func sparkline(
        _ slots: [Float?],
        range: ClosedRange<Int>,
        liveWatts: Double? = nil,
        maxPoints: Int? = nil
    ) -> PowerSparkline? {
        let raw = magnitudes(slots, range: range, liveWatts: liveWatts)
        let sampled = maxPoints.map { downsample(raw, maxPoints: $0) } ?? raw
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
