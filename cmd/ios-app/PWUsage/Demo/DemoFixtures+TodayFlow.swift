import Foundation
import PWUsageCore

extension DemoFixtures {
    /// "Today so far" for the Home tiles and the day screen alike, so both tell one story:
    /// the home used 21.6 kWh, solar made 15.2, the grid supplied 9.8 net and the battery banked 3.4 net.
    enum TodayEnergy {
        static let homeKwh = 21.6
        static let solarKwh = 15.2
        static let gridNetKwh = 9.8
        static let batteryNetKwh = -3.4
        /// Of the battery's net charge: it charges 5.0 kWh at midday and gives 1.6 back in the evening.
        static let batteryChargedKwh = 5.0
        static let batteryDischargedKwh = batteryChargedKwh + batteryNetKwh
    }

    /// One 5-minute slot of today's demo readings, in watt-hours. Battery is positive when charging, as in the
    /// day records; grid is what is left over.
    struct TodayFlowSlot {
        let solarWh: Double
        let loadWh: Double
        let batteryWh: Double
        var gridWh: Double { loadWh - solarWh + batteryWh }
    }

    /// Today's readings for `slotCount` slots. The whole day's shape is built once at 5-minute resolution
    /// and folded into the slots, so the totals match `TodayEnergy` whatever the real time of day.
    static func todayFlowSlots(count slotCount: Int) -> [TodayFlowSlot] {
        guard slotCount > 0 else { return [] }
        let fullDay = 288
        let hours = (0 ..< fullDay).map { 24 * (Double($0) + 0.5) / Double(fullDay) }
        let solar = scaled(hours.map(solarShape), toKwh: TodayEnergy.solarKwh)
        let load = scaled(hours.map(loadShape), toKwh: TodayEnergy.homeKwh)
        let charge = scaled(hours.map(chargeShape), toKwh: TodayEnergy.batteryChargedKwh)
        let discharge = scaled(hours.map(dischargeShape), toKwh: TodayEnergy.batteryDischargedKwh)
        return (0 ..< slotCount).map { slot in
            let first = slot * fullDay / slotCount
            let clamped = (first ..< max((slot + 1) * fullDay / slotCount, first + 1)).clamped(to: 0 ..< fullDay)
            return TodayFlowSlot(
                solarWh: clamped.reduce(0) { $0 + solar[$1] },
                loadWh: clamped.reduce(0) { $0 + load[$1] },
                batteryWh: clamped.reduce(0) { $0 + charge[$1] - discharge[$1] }
            )
        }
    }

    /// Overwrites the readings (those that are not nil) with today's demo flows.
    static func applyTodayFlow(
        solar: inout [Double?], load: inout [Double?], grid: inout [Double?], battery: inout [Double?]
    ) {
        for (slot, flow) in todayFlowSlots(count: solar.count(where: { $0 != nil })).enumerated() {
            solar[slot] = flow.solarWh
            load[slot] = flow.loadWh
            battery[slot] = flow.batteryWh
            grid[slot] = flow.gridWh
        }
    }

    private static func scaled(_ shape: [Double], toKwh kwh: Double) -> [Double] {
        let total = shape.reduce(0, +)
        guard total > 0 else { return shape }
        return shape.map { $0 / total * kwh * 1000 }
    }

    /// A smooth bell from 6:30 to 18:30.
    private static func solarShape(_ hour: Double) -> Double {
        guard (6.5 ... 18.5).contains(hour) else { return 0 }
        return pow(sin((hour - 6.5) / 12 * .pi), 1.4)
    }

    /// A base load with a morning peak, an EV charging block, furnace cycles and the evening cook.
    private static func loadShape(_ hour: Double) -> Double {
        var load = 0.45
        load += 0.5 * bump(hour, center: 7.5, width: 1)
        load += 1.8 * block(hour, from: 10, to: 12)
        load += 1.2 * block(hour, from: 5.0, to: 5.5) + 1.2 * block(hour, from: 6.0, to: 6.5)
        load += 1.2 * block(hour, from: 14.0, to: 14.5) + 1.2 * block(hour, from: 15.5, to: 16.0)
        load += 1.2 * block(hour, from: 20.5, to: 21.0) + 1.2 * block(hour, from: 22.0, to: 22.5)
        load += 1.1 * bump(hour, center: 18.2, width: 1.2)
        return load
    }

    private static func chargeShape(_ hour: Double) -> Double {
        block(hour, from: 9.5, to: 15.5) * bump(hour, center: 12.5, width: 4)
    }

    private static func dischargeShape(_ hour: Double) -> Double {
        block(hour, from: 17.5, to: 23.5) * (0.5 + bump(hour, center: 19, width: 2.5))
    }

    private static func bump(_ hour: Double, center: Double, width: Double) -> Double {
        exp(-pow((hour - center) / width, 2))
    }

    private static func block(_ hour: Double, from start: Double, to end: Double) -> Double {
        (start ..< end).contains(hour) ? 1 : 0
    }
}
