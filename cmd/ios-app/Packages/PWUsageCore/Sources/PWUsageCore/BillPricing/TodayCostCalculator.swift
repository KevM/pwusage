import Foundation

/// Computes today's TOU-netted cost from a 5-minute `SiteDayRecord` and tariff timeline,
/// matching server `EnergyRepo.getUsageByTOU` + `priceBillUsage` parity.
public enum TodayCostCalculator {
    private static let slotSeconds = EnergyFlowDay.slotSeconds

    private struct BucketKey: Hashable {
        let planName: String
        let periodName: String
        let buyRate: Double
        let sellRate: Double
    }

    public static func cost(
        day: SiteDayRecord,
        timeline: SiteTariffsTimelineResponse,
        currency: String? = nil,
        timeZone: TimeZone? = nil
    ) -> TodayEnergyCost? {
        guard day.status != .missing,
              let resolvedZone = timeZone ?? TimeZone(identifier: timeline.timezone) else {
            return nil
        }
        let resolver = RatePeriodResolver(
            periods: timeline.periods,
            timeZone: resolvedZone,
            holidayDates: timeline.holidayDates
        )
        guard let resolver,
              let buckets = accumulateBuckets(day: day, resolver: resolver) else {
            return nil
        }

        let resolvedCurrency = (currency?.isEmpty == false ? currency : nil)
            ?? (timeline.currency.isEmpty ? "USD" : timeline.currency)
        return price(buckets: buckets, currency: resolvedCurrency)
    }

    private static func accumulateBuckets(
        day: SiteDayRecord,
        resolver: RatePeriodResolver
    ) -> [BillUsageBucket]? {
        var buckets: [BillUsageBucket] = []
        var indexByKey: [BucketKey: Int] = [:]

        for slot in day.gridWh.indices {
            guard let gridWh = day.gridWh[slot] else { continue }
            guard gridWh.isFinite else { return nil }

            let slotTime = day.dayStart.addingTimeInterval(TimeInterval(slot) * slotSeconds)
            guard let match = resolver.scheduleMatch(at: slotTime) else { return nil }

            let buyRate = match.window.buyRate
            let sellRate = match.window.sellRate
            guard buyRate.isFinite, sellRate.isFinite else { return nil }

            let planName = match.period.name.isEmpty ? "Unknown" : match.period.name
            let periodName = match.window.effectivePeriodKey
            let key = BucketKey(
                planName: planName,
                periodName: periodName,
                buyRate: buyRate,
                sellRate: sellRate
            )

            if let index = indexByKey[key] {
                buckets[index].gridWh += gridWh
            } else {
                indexByKey[key] = buckets.count
                buckets.append(BillUsageBucket(
                    planName: planName,
                    periodName: periodName,
                    buyRate: buyRate,
                    sellRate: sellRate,
                    gridWh: gridWh,
                    loadWh: 0,
                    solarWh: 0
                ))
            }
        }

        return buckets.isEmpty ? nil : buckets
    }

    private static func price(buckets: [BillUsageBucket], currency: String) -> TodayEnergyCost? {
        let costs = BillPricing.costs(buckets)
        var importCharges = 0.0
        var exportCredits = 0.0

        for cost in costs {
            guard cost.isFinite else { return nil }
            if cost > 0 {
                importCharges += cost
            } else if cost < 0 {
                exportCredits += -cost
            }
        }

        guard importCharges.isFinite, exportCredits.isFinite else { return nil }
        let netCost = importCharges - exportCredits
        let result = TodayEnergyCost(
            netCost: netCost == 0 ? 0 : netCost,
            importCharges: importCharges,
            exportCredits: exportCredits,
            currency: currency
        )
        return result.isValid ? result : nil
    }
}
