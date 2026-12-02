// Kept out of EnergyFlowDay.swift: the Wasm build copies that file without SiteDaysResponse.swift.
extension EnergyFlowDay {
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
}
