#if DEBUG
    import PWUsageCore
    import SwiftUI

    enum DayEnergyPreviewFixtures {
        static let timeZone = TimeZone(identifier: "America/Chicago") ?? .gmt
        static let dayStart: Date = {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            return calendar.date(from: DateComponents(year: 2027, month: 1, day: 15)) ?? .now
        }()

        /// 1:30 PM on the fixture day.
        static let now = dayStart.addingTimeInterval(13.5 * 3600)

        /// A sunny day up to `now`: solar peaks near 5 kW at noon; the battery discharges early, charges mid-morning.
        static var day: EnergyFlowDay {
            let slots = Int(now.timeIntervalSince(dayStart) / 300)
            func wattHours(_ kilowatts: (Double) -> Double) -> [Float?] {
                (0 ..< slots).map { slot in Float(kilowatts(Double(slot) / 12) * 1000 / 12) }
            }
            let solar: (Double) -> Double = { hour in max(0, 5 * sin((hour - 7) / 10 * .pi)) }
            let load: (Double) -> Double = { hour in 1 + 0.8 * sin(hour / 3) * sin(hour / 3) }
            let battery: (Double) -> Double = { hour in hour < 8 ? -0.6 : (hour < 11 ? 1.2 : 0) }
            var soc = 48.0
            let batterySoc: [Float?] = (0 ..< slots).map { slot in
                let batteryWh = battery(Double(slot) / 12) * 1000 / 12
                soc = min(max(soc + (batteryWh / 13_500) * 100, 15), 100)
                return Float(soc)
            }
            return EnergyFlowDay(
                day: "2027-01-15", dayStart: dayStart,
                solarWh: wattHours(solar), loadWh: wattHours(load),
                gridWh: wattHours { load($0) - solar($0) + battery($0) },
                batteryWh: wattHours(battery), batterySoc: batterySoc
            )
        }

        static var forecast: [SolarForecastInterval] {
            (0 ..< 20).map { index in
                let start = dayStart.addingTimeInterval(Double(7 + index / 2) * 3600 + Double(index % 2) * 1800)
                let hour = 7 + Double(index) / 2
                return SolarForecastInterval(
                    periodStart: start, periodEnd: start.addingTimeInterval(1800),
                    powerKw: max(0, 5.2 * sin((hour - 7) / 10 * .pi))
                )
            }
        }

        static var model: DayChartModel {
            DayChartModel(day: day, forecast: forecast, now: now, timeZone: timeZone)
        }
    }

    private struct DayChartPreview: View {
        var compact = false

        var body: some View {
            StatusCard {
                DayEnergyChart(model: DayEnergyPreviewFixtures.model, timeZone: DayEnergyPreviewFixtures.timeZone,
                               compact: compact)
            }
            .padding()
            .background(SectionTheme.groupedBackground)
        }
    }

    #Preview("Chart, light") { DayChartPreview().preferredColorScheme(.light) }
    #Preview("Chart, dark") { DayChartPreview().preferredColorScheme(.dark) }
    #Preview("Compact, light") { DayChartPreview(compact: true).preferredColorScheme(.light) }
    #Preview("Compact, dark") { DayChartPreview(compact: true).preferredColorScheme(.dark) }
#endif
