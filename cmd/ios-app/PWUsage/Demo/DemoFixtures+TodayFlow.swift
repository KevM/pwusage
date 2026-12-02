import Foundation
import PWUsageCore

extension DemoFixtures {
    /// One 5-minute slot of today's demo readings, in watt-hours. Battery is positive when charging, as in the
    /// day records; grid is what is left over.
    struct TodayFlowSlot {
        let solarWh: Double
        let loadWh: Double
        let batteryWh: Double
        var gridWh: Double { loadWh - solarWh + batteryWh }
    }

    private static let slotSeconds: TimeInterval = 300

    /// Today's demo readings by clock time: the slots that have started before `asOf`, oldest first. One shape
    /// of realistic magnitudes (solar peaks near 5.5 kW) cut off at `asOf`, so the chart is plausible at any
    /// hour and the Home tiles, summed from these same slots, always agree with it.
    static func todayFlowSlots(asOf: Date) -> [TodayFlowSlot] {
        let dayStart = calendar.startOfDay(for: asOf)
        let elapsed = asOf.timeIntervalSince(dayStart)
        guard elapsed > 0 else { return [] }
        let count = Int((elapsed / slotSeconds).rounded(.up))
        return (0 ..< count).map { slot in
            let hour = (Double(slot) + 0.5) * slotSeconds / 3600
            let wattHoursPerKilowatt = 1000 * slotSeconds / 3600
            return TodayFlowSlot(
                solarWh: solarShape(hour) * wattHoursPerKilowatt,
                loadWh: loadShape(hour) * wattHoursPerKilowatt,
                batteryWh: (chargeShape(hour) - dischargeShape(hour)) * wattHoursPerKilowatt
            )
        }
    }

    /// Today so far as a flow day, for totals. Slots after `asOf` are nil.
    static func todayFlowDay(asOf: Date) -> EnergyFlowDay {
        let dayStart = calendar.startOfDay(for: asOf)
        let slots = todayFlowSlots(asOf: asOf)
        var soc = 32.0
        let batterySoc: [Float?] = slots.map { slot in
            // Integrate against a 13.5 kWh Powerwall so the demo charge curve matches the power flows.
            soc = min(max(soc + (slot.batteryWh / 13_500) * 100, 15), 100)
            return Float(soc)
        }
        return EnergyFlowDay(
            day: localDateText(dayStart), dayStart: dayStart,
            solarWh: slots.map { Float($0.solarWh) }, loadWh: slots.map { Float($0.loadWh) },
            gridWh: slots.map { Float($0.gridWh) }, batteryWh: slots.map { Float($0.batteryWh) },
            batterySoc: batterySoc
        )
    }

    /// Today's full site-local day record for `POST /api/site/[id]/days/today/refresh` in demo mode.
    static func todayDayRecord(asOf: Date) -> SiteDayRecord {
        let dayStart = calendar.startOfDay(for: asOf)
        let nextDay = calendar.date(byAdding: .day, value: 1, to: dayStart) ?? dayStart.addingTimeInterval(86_400)
        let slotCount = max(1, Int(nextDay.timeIntervalSince(dayStart) / slotSeconds))
        var solar = [Double?](repeating: nil, count: slotCount)
        var load = [Double?](repeating: nil, count: slotCount)
        var grid = [Double?](repeating: nil, count: slotCount)
        var battery = [Double?](repeating: nil, count: slotCount)
        var batterySoc = [Double?](repeating: nil, count: slotCount)
        let flowSlots = todayFlowSlots(asOf: asOf)
        var soc = 32.0
        for (slot, flow) in flowSlots.enumerated() where slot < slotCount {
            solar[slot] = flow.solarWh
            load[slot] = flow.loadWh
            grid[slot] = flow.gridWh
            battery[slot] = flow.batteryWh
            soc = min(max(soc + (flow.batteryWh / 13_500) * 100, 15), 100)
            batterySoc[slot] = soc
        }
        let flow = EnergyFlowDay(
            day: localDateText(dayStart),
            dayStart: dayStart,
            solarWh: solar.map { $0.map(Float.init) },
            loadWh: load.map { $0.map(Float.init) },
            gridWh: grid.map { $0.map(Float.init) },
            batteryWh: battery.map { $0.map(Float.init) },
            batterySoc: batterySoc.map { $0.map(Float.init) }
        )
        return SiteDayRecord(
            day: localDateText(dayStart),
            dayStart: dayStart,
            status: .open,
            final: false,
            fetchedAt: source(asOf),
            totals: DayEnergyTotals.sum(flow),
            solarWh: solar,
            loadWh: load,
            gridWh: grid,
            batteryWh: battery,
            batterySoc: batterySoc
        )
    }

    /// The Home tiles' "today so far" figures, summed from the day's own slots.
    static func todayTiles(asOf: Date) -> [String: Double] {
        let totals = DayEnergyTotals.sum(todayFlowDay(asOf: asOf))
        return [
            "homeKwh": totals.loadWh / 1000,
            "solarKwh": totals.solarWh / 1000,
            "gridNetKwh": (totals.importWh - totals.exportWh) / 1000,
            "batteryNetKwh": (totals.dischargeWh - totals.chargeWh) / 1000
        ]
    }

    /// Overwrites the readings (those that are not nil) with today's demo flows.
    static func applyTodayFlow(
        asOf: Date, solar: inout [Double?], load: inout [Double?], grid: inout [Double?], battery: inout [Double?]
    ) {
        for (slot, flow) in todayFlowSlots(asOf: asOf).enumerated() where slot < solar.count {
            solar[slot] = flow.solarWh
            load[slot] = flow.loadWh
            battery[slot] = flow.batteryWh
            grid[slot] = flow.gridWh
        }
    }

    /// A smooth bell from 6:30 to 18:30, peaking near 5.5 kW.
    private static func solarShape(_ hour: Double) -> Double {
        guard (6.5 ... 18.5).contains(hour) else { return 0 }
        return 5.5 * pow(sin((hour - 6.5) / 12 * .pi), 1.4)
    }

    /// A base load in kW with a morning peak, an EV charging block, furnace cycles and the evening cook.
    private static func loadShape(_ hour: Double) -> Double {
        var load = 0.45
        load += 0.5 * bump(hour, center: 7.5, width: 1)
        load += 3.0 * block(hour, from: 10, to: 12)
        load += 1.2 * block(hour, from: 5.0, to: 5.5) + 1.2 * block(hour, from: 6.0, to: 6.5)
        load += 1.2 * block(hour, from: 14.0, to: 14.5) + 1.2 * block(hour, from: 15.5, to: 16.0)
        load += 1.2 * block(hour, from: 20.5, to: 21.0) + 1.2 * block(hour, from: 22.0, to: 22.5)
        load += 1.1 * bump(hour, center: 18.2, width: 1.2)
        return load
    }

    private static func chargeShape(_ hour: Double) -> Double {
        2.5 * block(hour, from: 9, to: 16) * bump(hour, center: 12.5, width: 3)
    }

    private static func dischargeShape(_ hour: Double) -> Double {
        2.0 * block(hour, from: 17.5, to: 22.5) * (0.3 + bump(hour, center: 19.5, width: 1.5))
    }

    private static func bump(_ hour: Double, center: Double, width: Double) -> Double {
        exp(-pow((hour - center) / width, 2))
    }

    private static func block(_ hour: Double, from start: Double, to end: Double) -> Double {
        (start ..< end).contains(hour) ? 1 : 0
    }
}
