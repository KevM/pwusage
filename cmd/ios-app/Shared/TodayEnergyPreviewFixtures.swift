#if DEBUG
    import Foundation
    import PWUsageCore

    /// Shared by Xcode previews and visual checks. No App Group reads or networking.
    enum TodayEnergyPreviewFixtures {
        static let date = Date(timeIntervalSince1970: 1_792_008_000)
        static let timezone = "America/Chicago"

        static func snapshot(homeKwh: Double = 18.4, solarKwh: Double = 22.6,
                             gridNetKwh: Double = -2.4, batteryNetKwh: Double = -1.8,
                             stateOfCharge: Double? = 78, sourceAge: TimeInterval = 5 * 60,
                             chargeAge: TimeInterval = 5 * 60, complete: Bool = true,
                             siteName: String = "Home",
                             todayCost: TodayEnergyCost? = TodayEnergyCost(
                                 netCost: 2.47, importCharges: 3.12, exportCredits: 0.65, currency: "USD"),
                             flowDay includesFlowDay: Bool = true
        ) -> TodayEnergySnapshot {
            TodayEnergySnapshot(siteID: "preview-home", siteName: siteName, timezone: timezone, fetchedAt: date,
                                energy: TodayEnergy(localDate: TodayEnergySnapshot.localDate(date, timezone: timezone),
                                                    homeKwh: homeKwh, solarKwh: solarKwh, gridNetKwh: gridNetKwh,
                                                    batteryNetKwh: batteryNetKwh, activeTariff: "Off peak",
                                                    todayComplete: complete,
                                                    energyDataThrough: date.addingTimeInterval(-sourceAge)),
                                todayCost: todayCost,
                                batteryStateOfCharge: stateOfCharge,
                                batteryStateOfChargeAt: date.addingTimeInterval(-chargeAge),
                                flowDay: includesFlowDay ? flowDay : nil,
                                solarForecast: includesFlowDay ? solarForecast : nil)
        }

        private static var dayStart: Date {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: timezone) ?? .current
            return calendar.startOfDay(for: date)
        }

        /// Recorded slots run from midnight to five minutes before `date`; the rest of the day is empty.
        private static var recordedSlots: Int { Int(date.timeIntervalSince(dayStart) / 300) }

        /// Solar bell, steady home, grid import morning and evening, battery charging midday (Wh per 5 minutes).
        static var flowDay: EnergyFlowDay {
            let count = recordedSlots
            func series(_ value: (Double) -> Double) -> [Float?] {
                (0 ..< 288).map { slot in
                    slot < count ? Float(value(Double(slot) * 5 / 60)) : nil
                }
            }
            func bell(_ hour: Double) -> Double { max(0, sin((hour - 7) / 12 * .pi)) }
            return EnergyFlowDay(
                day: TodayEnergySnapshot.localDate(date, timezone: timezone), dayStart: dayStart,
                solarWh: series { 520 * bell($0) },
                loadWh: series { 150 + 40 * sin($0 / 3) },
                gridWh: series { $0 < 8 || $0 > 17 ? 120 : 0 },
                batteryWh: series { (9 ... 15).contains($0) ? -260 * bell($0) : 0 },
                batterySoc: series { min(100, 20 + max(0, $0 - 8) * 11) })
        }

        /// Hourly corrected forecast across the whole local day, bell-shaped around solar noon.
        static var solarForecast: [SolarForecastInterval] {
            (6 ... 19).map { hour in
                let start = dayStart.addingTimeInterval(TimeInterval(hour) * 3600)
                let power = max(0, 6.2 * sin((Double(hour) + 0.5 - 7) / 12 * .pi))
                return SolarForecastInterval(periodStart: start, periodEnd: start.addingTimeInterval(3600),
                                             powerKw: power)
            }
        }
    }
#endif
