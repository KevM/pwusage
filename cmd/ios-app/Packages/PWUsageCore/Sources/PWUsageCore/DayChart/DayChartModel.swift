import Foundation

/// One 5-minute slot of the day chart. Series are average kW over the slot (Wh × 12 / 1000).
public struct DayChartPoint: Equatable, Sendable {
    public let time: Date
    public let solarKw: Double?
    public let loadKw: Double?
    public let gridKw: Double?
    public let batteryKw: Double?
    /// The part of load that solar covers, `min(solar, load)`; nil when either is missing.
    public let solarCoveredKw: Double?
    /// Battery state of charge in percent (`0 ... 100`), when recorded for this slot.
    public let batterySoc: Double?
}

/// One validated battery state-of-charge reading for the SoC chart below the power plot.
public struct DayChartSocPoint: Equatable, Sendable {
    public let time: Date
    public let percent: Double

    public init(time: Date, percent: Double) {
        self.time = time
        self.percent = percent
    }
}

/// A solar forecast point: an interval's start, clipped into the day.
public struct DayChartForecastPoint: Equatable, Sendable {
    public let time: Date
    public let powerKw: Double
}

/// What a drag over the chart picks: the snapped slot time, its readings when the slot has any,
/// the solar forecast at that time when one covers it, and the battery level there when known.
public struct DayChartSelection: Equatable, Sendable {
    public let time: Date
    /// Nil past the last reading, where only the forecast exists.
    public let point: DayChartPoint?
    public let forecastKw: Double?
    /// Battery state of charge (%) at or near `time`, nil past the last reading or when SoC is absent.
    public let batterySoc: Double?

    public init(time: Date, point: DayChartPoint?, forecastKw: Double?, batterySoc: Double? = nil) {
        self.time = time
        self.point = point
        self.forecastKw = forecastKw
        self.batterySoc = batterySoc
    }
}

/// The presentation model behind the day energy chart. Pure: the views render it, nothing here
/// fetches or formats text.
public struct DayChartModel: Equatable, Sendable {
    private static let slotSeconds: TimeInterval = 300
    private static let headroom = 1.1

    public let dayStart: Date
    public let axisEnd: Date
    /// One per slot from the start of the day through the last slot with any reading.
    public let points: [DayChartPoint]
    /// Empty unless the day is today and forecast intervals overlap it; never past `axisEnd`.
    public let forecast: [DayChartForecastPoint]
    /// Set only when the day is today.
    public let now: Date?
    public let yDomain: ClosedRange<Double>
    public let totals: DayEnergyTotals
    /// The forecast intervals behind `forecast`, clipped to the day, for looking up a selected time.
    private let forecastIntervals: [SolarForecastInterval]

    public var hasReadings: Bool { !points.isEmpty }
    public var hasBatterySoc: Bool { points.contains { $0.batterySoc != nil } }

    public init(day: EnergyFlowDay, forecast intervals: [SolarForecastInterval], now: Date, timeZone: TimeZone) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let dayStart = day.dayStart
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) ?? dayStart.addingTimeInterval(86_400)
        let isToday = now >= dayStart && now < dayEnd
        let slotCount = Int((dayEnd.timeIntervalSince(dayStart) / Self.slotSeconds).rounded())

        let points = Self.points(day, slotCount: slotCount, dayStart: dayStart)
        let axisEnd = isToday
            ? Self.todayAxisEnd(now: now, intervals: intervals, dayStart: dayStart, dayEnd: dayEnd)
            : dayEnd
        let forecastIntervals = isToday
            ? intervals.filter { $0.periodStart < min(dayEnd, axisEnd) && $0.periodEnd > dayStart }
            : []
        let forecast = isToday
            ? Self.forecast(intervals, dayStart: dayStart, dayEnd: dayEnd).filter { $0.time <= axisEnd }
            : []

        self.dayStart = dayStart
        self.points = points
        self.forecast = forecast
        self.forecastIntervals = forecastIntervals
        self.now = isToday ? now : nil
        self.totals = DayEnergyTotals.sum(day)
        self.axisEnd = axisEnd
        self.yDomain = Self.yDomain(points: points, forecast: forecast)
    }

    /// The point for the slot nearest `time`, ties going to the later slot; nil outside `points`.
    public func point(nearest time: Date) -> DayChartPoint? {
        let slot = Int((time.timeIntervalSince(dayStart) / Self.slotSeconds + 0.5).rounded(.down))
        guard points.indices.contains(slot) else { return nil }
        return points[slot]
    }

    /// The Y domain for a subset of visible series (and optionally the solar forecast), with 10% headroom.
    public func yDomain(for visibleSeries: Set<DayChartSeries>, includeForecast: Bool = true) -> ClosedRange<Double> {
        let seriesValues = points.flatMap { point in
            visibleSeries.compactMap { $0.kilowatts(point) }
        }
        let forecastValues = includeForecast ? forecast.map(\.powerKw) : []
        let values = seriesValues + forecastValues
        let lower = min(0, values.min() ?? 0)
        let upper = max(1, values.max() ?? 1) * Self.headroom
        return lower ... upper
    }

    /// Validated battery SoC readings split into continuous runs; gaps longer than `maxGap` break the line.
    public func socRuns(maxGap: TimeInterval = 7200) -> [[DayChartSocPoint]] {
        var runs: [[DayChartSocPoint]] = []
        var current: [DayChartSocPoint] = []
        for point in points {
            guard let percent = point.batterySoc else { continue }
            if let previous = current.last, point.time.timeIntervalSince(previous.time) > maxGap {
                runs.append(current)
                current = []
            }
            current.append(DayChartSocPoint(time: point.time, percent: percent))
        }
        if !current.isEmpty { runs.append(current) }
        return runs
    }

    /// The selection for a drag at `time`, snapped to the nearest slot and clamped to the axis, so a
    /// drag past now still reads the forecast.
    public func selection(at time: Date) -> DayChartSelection {
        let clamped = min(max(time, dayStart), axisEnd)
        let slot = Int((clamped.timeIntervalSince(dayStart) / Self.slotSeconds + 0.5).rounded(.down))
        let snapped = min(dayStart.addingTimeInterval(Double(slot) * Self.slotSeconds), axisEnd)
        let forecastKw = forecastIntervals
            .last { $0.periodStart <= snapped && snapped < $0.periodEnd }?
            .powerKw
        let point = points.indices.contains(slot) ? points[slot] : nil
        let batterySoc = point.flatMap { $0.batterySoc ?? nearestBatterySoc(to: slot, maxOffset: 3) }
        return DayChartSelection(time: snapped, point: point, forecastKw: forecastKw, batterySoc: batterySoc)
    }

    /// Looks within `maxOffset` slots (15 min by default) so scrubbing between sparse SoC readings still reads one.
    private func nearestBatterySoc(to slot: Int, maxOffset: Int) -> Double? {
        for offset in 1 ... maxOffset {
            if points.indices.contains(slot - offset), let soc = points[slot - offset].batterySoc {
                return soc
            }
            if points.indices.contains(slot + offset), let soc = points[slot + offset].batterySoc {
                return soc
            }
        }
        return nil
    }

    private static func points(_ day: EnergyFlowDay, slotCount: Int, dayStart: Date) -> [DayChartPoint] {
        let series = [day.solarWh, day.loadWh, day.gridWh, day.batteryWh]
        guard let lastReading = (0 ..< slotCount).last(where: { slot in
            series.contains { slot < $0.count && $0[slot] != nil }
        }) else { return [] }
        return (0 ... lastReading).map { slot in
            let solar = kilowatts(day.solarWh, slot)
            let load = kilowatts(day.loadWh, slot)
            return DayChartPoint(
                time: dayStart.addingTimeInterval(Double(slot) * slotSeconds),
                solarKw: solar,
                loadKw: load,
                gridKw: kilowatts(day.gridWh, slot),
                batteryKw: kilowatts(day.batteryWh, slot),
                solarCoveredKw: solar.flatMap { solar in load.map { min(solar, $0) } },
                batterySoc: stateOfCharge(day.batterySoc, slot)
            )
        }
    }

    private static func kilowatts(_ series: [Float?], _ slot: Int) -> Double? {
        guard slot < series.count, let wattHours = series[slot] else { return nil }
        return Double(wattHours) * 12 / 1000
    }

    private static func stateOfCharge(_ series: [Float?], _ slot: Int) -> Double? {
        guard slot < series.count, let percent = series[slot], percent.isFinite, (0 ... 100).contains(percent) else {
            return nil
        }
        return Double(percent)
    }

    private static func forecast(
        _ intervals: [SolarForecastInterval], dayStart: Date, dayEnd: Date
    ) -> [DayChartForecastPoint] {
        intervals
            .filter { $0.periodStart < dayEnd && $0.periodEnd > dayStart }
            .map { DayChartForecastPoint(time: max($0.periodStart, dayStart), powerKw: $0.powerKw) }
    }

    /// Today runs until the last productive forecast interval ends, or now if that is later.
    private static func todayAxisEnd(
        now: Date, intervals: [SolarForecastInterval], dayStart: Date, dayEnd: Date
    ) -> Date {
        let lastProductiveEnd = intervals
            .filter { $0.powerKw > 0 && $0.periodStart < dayEnd && $0.periodEnd > dayStart }
            .map { min($0.periodEnd, dayEnd) }
            .max()
        return min(dayEnd, max(now, lastProductiveEnd ?? now))
    }

    private static func yDomain(points: [DayChartPoint], forecast: [DayChartForecastPoint]) -> ClosedRange<Double> {
        let series = points.flatMap { [$0.solarKw, $0.loadKw, $0.gridKw, $0.batteryKw] }
        let values = series.compactMap(\.self) + forecast.map(\.powerKw)
        let lower = min(0, values.min() ?? 0)
        let upper = max(1, values.max() ?? 1) * headroom
        return lower ... upper
    }
}
