import Foundation

/// A day's energy totals, the client half of the server's `dayTotals` (`day-records.ts`).
public struct DayEnergyTotals: Codable, Equatable, Sendable {
    public let solarWh: Double
    public let loadWh: Double
    public let importWh: Double
    public let exportWh: Double
    public let chargeWh: Double
    public let dischargeWh: Double

    public init(
        solarWh: Double, loadWh: Double, importWh: Double, exportWh: Double, chargeWh: Double, dischargeWh: Double
    ) {
        self.solarWh = solarWh
        self.loadWh = loadWh
        self.importWh = importWh
        self.exportWh = exportWh
        self.chargeWh = chargeWh
        self.dischargeWh = dischargeWh
    }

    /// The server's rules over the day's 5-minute slots, skipping nil slots: import and export are
    /// the positive and negative grid slots, charge and discharge the positive and negative battery
    /// slots. Each total is rounded to 0.1 Wh.
    public static func sum(_ day: EnergyFlowDay) -> DayEnergyTotals {
        func total(_ slots: [Float?], _ part: (Double) -> Double) -> Double {
            let sum = slots.reduce(0.0) { $0 + part(Double($1 ?? 0)) }
            return (sum * 10).rounded() / 10
        }
        return DayEnergyTotals(
            solarWh: total(day.solarWh) { $0 },
            loadWh: total(day.loadWh) { $0 },
            importWh: total(day.gridWh) { max($0, 0) },
            exportWh: total(day.gridWh) { max(-$0, 0) },
            chargeWh: total(day.batteryWh) { max($0, 0) },
            dischargeWh: total(day.batteryWh) { max(-$0, 0) }
        )
    }
}
