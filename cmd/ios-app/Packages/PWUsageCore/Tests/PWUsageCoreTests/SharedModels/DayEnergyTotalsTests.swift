import Foundation
@testable import PWUsageCore
import Testing

@Suite("Day energy totals")
struct DayEnergyTotalsTests {
    private func flowDay(
        solar: [Float?], load: [Float?], grid: [Float?], battery: [Float?]
    ) -> EnergyFlowDay {
        EnergyFlowDay(
            day: "2026-11-02", dayStart: Date(timeIntervalSince1970: 1_793_599_200),
            solarWh: solar, loadWh: load, gridWh: grid, batteryWh: battery,
            batterySoc: Array(repeating: nil, count: solar.count)
        )
    }

    @Test("Sums samples with the server's sign rules")
    func sumMatchesServerRules() {
        let totals = DayEnergyTotals.sum(flowDay(
            solar: [10, 5], load: [4, 6], grid: [3, -1], battery: [-2, 1]
        ))
        #expect(totals == DayEnergyTotals(
            solarWh: 15, loadWh: 10, importWh: 3, exportWh: 1, chargeWh: 1, dischargeWh: 2
        ))
    }

    @Test("A nil slot is skipped")
    func nilSlotIsSkipped() {
        let totals = DayEnergyTotals.sum(flowDay(
            solar: [10, nil], load: [4, nil], grid: [3, -1], battery: [nil, 1]
        ))
        #expect(totals == DayEnergyTotals(
            solarWh: 10, loadWh: 4, importWh: 3, exportWh: 1, chargeWh: 1, dischargeWh: 0
        ))
    }

    @Test("Rounds to 0.1 Wh")
    func roundsToTenthWattHour() {
        let totals = DayEnergyTotals.sum(flowDay(
            solar: [0.04, 0.04], load: [0, 0], grid: [0, 0], battery: [0, 0]
        ))
        #expect(totals.solarWh == 0.1)
    }
}
