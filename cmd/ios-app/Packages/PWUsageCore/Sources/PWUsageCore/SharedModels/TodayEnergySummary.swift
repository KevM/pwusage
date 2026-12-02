import Foundation

/// Pure daily energy summary derived from a day's 5-minute Wh slot arrays.
public struct TodayEnergySummary: Equatable, Sendable {
    private static let slotSeconds = EnergyFlowDay.slotSeconds

    public let localDate: String
    public let homeKwh: Double
    public let solarKwh: Double
    /// Net grid energy in kWh, + import / − export.
    public let gridNetKwh: Double
    public let importKwh: Double
    public let exportKwh: Double
    /// Net battery energy in kWh, + discharge / − charge.
    public let batteryNetKwh: Double
    public let todayComplete: Bool
    public let energyDataThrough: Date?
    public let latestBatterySoc: Double?
    public let latestBatterySocAt: Date?

    public var todayTotals: MobileLiveResponse.Today {
        MobileLiveResponse.Today(
            homeKwh: homeKwh,
            solarKwh: solarKwh,
            gridNetKwh: gridNetKwh,
            batteryNetKwh: batteryNetKwh
        )
    }

    public init(
        localDate: String,
        homeKwh: Double,
        solarKwh: Double,
        gridNetKwh: Double,
        importKwh: Double,
        exportKwh: Double,
        batteryNetKwh: Double,
        todayComplete: Bool,
        energyDataThrough: Date?,
        latestBatterySoc: Double?,
        latestBatterySocAt: Date?
    ) {
        self.localDate = localDate
        self.homeKwh = homeKwh
        self.solarKwh = solarKwh
        self.gridNetKwh = gridNetKwh
        self.importKwh = importKwh
        self.exportKwh = exportKwh
        self.batteryNetKwh = batteryNetKwh
        self.todayComplete = todayComplete
        self.energyDataThrough = energyDataThrough
        self.latestBatterySoc = latestBatterySoc
        self.latestBatterySocAt = latestBatterySocAt
    }

    public init(day: SiteDayRecord) {
        self = Self.summarize(
            localDate: day.day,
            dayStart: day.dayStart,
            status: day.status,
            totals: day.totals,
            series: SeriesInput(
                solarWh: day.solarWh,
                loadWh: day.loadWh,
                gridWh: day.gridWh,
                batteryWh: day.batteryWh,
                batterySoc: day.batterySoc
            )
        )
    }

    public init(flowDay: EnergyFlowDay, status: SiteDayRecord.Status = .open) {
        self = Self.summarize(
            localDate: flowDay.day,
            dayStart: flowDay.dayStart,
            status: status,
            totals: nil,
            series: SeriesInput(
                solarWh: flowDay.solarWh.map { $0.map(Double.init) },
                loadWh: flowDay.loadWh.map { $0.map(Double.init) },
                gridWh: flowDay.gridWh.map { $0.map(Double.init) },
                batteryWh: flowDay.batteryWh.map { $0.map(Double.init) },
                batterySoc: flowDay.batterySoc.map { $0.map(Double.init) }
            )
        )
    }

    public func todayEnergy(activeTariff: String? = nil) -> TodayEnergy {
        TodayEnergy(
            localDate: localDate,
            homeKwh: homeKwh,
            solarKwh: solarKwh,
            gridNetKwh: gridNetKwh,
            batteryNetKwh: batteryNetKwh,
            activeTariff: activeTariff,
            todayComplete: todayComplete,
            energyDataThrough: energyDataThrough
        )
    }

    public func batteryStateOfCharge(at now: Date) -> Double? {
        MobileLiveResponse.validatedStateOfCharge(latestBatterySoc, takenAt: latestBatterySocAt, now: now)
    }

    private struct SeriesInput {
        let solarWh: [Double?]
        let loadWh: [Double?]
        let gridWh: [Double?]
        let batteryWh: [Double?]
        let batterySoc: [Double?]
    }

    private struct SeriesSums {
        var solarWh = 0.0
        var loadWh = 0.0
        var gridNetWh = 0.0
        var importWh = 0.0
        var exportWh = 0.0
        var batteryWh = 0.0
        var lastReadingSlot: Int?
        var hasGapBeforeLastReading = false
    }

    private static func summarize(
        localDate: String,
        dayStart: Date,
        status: SiteDayRecord.Status,
        totals: DayEnergyTotals?,
        series: SeriesInput
    ) -> Self {
        guard status != .missing else {
            return empty(localDate: localDate)
        }

        let sums = sumSeries(series)
        let lastSocSlot = series.batterySoc.indices.last { index in
            guard let soc = series.batterySoc[index] else { return false }
            return soc.isFinite && (0 ... 100).contains(soc)
        }
        let latestSoc = lastSocSlot.flatMap { series.batterySoc[$0] }
        let latestSocAt = lastSocSlot.map { dayStart.addingTimeInterval(TimeInterval($0) * slotSeconds) }
        let energyDataThrough = sums.lastReadingSlot.map {
            dayStart.addingTimeInterval(TimeInterval($0) * slotSeconds)
        }

        // Prefer server-computed `day.totals` when present so off-grid archive samples
        // (omitted from the 5-minute slot arrays) are still counted in Today's totals.
        let homeWh = totals?.loadWh ?? sums.loadWh
        let solarWh = totals?.solarWh ?? sums.solarWh
        let importWh = totals?.importWh ?? sums.importWh
        let exportWh = totals?.exportWh ?? sums.exportWh
        let rawGridNetWh = totals.map { $0.importWh - $0.exportWh } ?? sums.gridNetWh
        let gridNetWh = rawGridNetWh == 0 ? 0 : rawGridNetWh
        // Avoid -0.0 when balanced, matching server sumTodayRows (`0 - batteryWh`, +discharge / -charge).
        let rawBatteryNetWh = totals.map { $0.dischargeWh - $0.chargeWh } ?? (0 - sums.batteryWh)
        let batteryNetWh = rawBatteryNetWh == 0 ? 0 : rawBatteryNetWh

        return Self(
            localDate: localDate,
            homeKwh: homeWh / 1000,
            solarKwh: solarWh / 1000,
            gridNetKwh: gridNetWh / 1000,
            importKwh: importWh / 1000,
            exportKwh: exportWh / 1000,
            batteryNetKwh: batteryNetWh / 1000,
            todayComplete: status != .gapped && !sums.hasGapBeforeLastReading,
            energyDataThrough: energyDataThrough,
            latestBatterySoc: latestSoc,
            latestBatterySocAt: latestSocAt
        )
    }

    private static func empty(localDate: String) -> Self {
        Self(
            localDate: localDate,
            homeKwh: 0,
            solarKwh: 0,
            gridNetKwh: 0,
            importKwh: 0,
            exportKwh: 0,
            batteryNetKwh: 0,
            todayComplete: false,
            energyDataThrough: nil,
            latestBatterySoc: nil,
            latestBatterySocAt: nil
        )
    }

    private static func sumSeries(_ series: SeriesInput) -> SeriesSums {
        let slotCount = [
            series.solarWh.count,
            series.loadWh.count,
            series.gridWh.count,
            series.batteryWh.count
        ].max() ?? 0

        var sums = SeriesSums()
        var sawMissingSlot = false

        for slot in 0 ..< slotCount {
            let solar = finiteValue(series.solarWh, at: slot)
            let load = finiteValue(series.loadWh, at: slot)
            let grid = finiteValue(series.gridWh, at: slot)
            let battery = finiteValue(series.batteryWh, at: slot)

            if solar != nil || load != nil || grid != nil || battery != nil {
                if sawMissingSlot { sums.hasGapBeforeLastReading = true }
                sums.lastReadingSlot = slot
            } else {
                sawMissingSlot = true
            }

            if let solar { sums.solarWh += solar }
            if let load { sums.loadWh += load }
            if let grid {
                sums.gridNetWh += grid
                if grid > 0 { sums.importWh += grid } else if grid < 0 { sums.exportWh += -grid }
            }
            if let battery { sums.batteryWh += battery }
        }
        return sums
    }

    private static func finiteValue(_ series: [Double?], at slot: Int) -> Double? {
        guard slot < series.count, let value = series[slot], value.isFinite else { return nil }
        return value
    }
}
