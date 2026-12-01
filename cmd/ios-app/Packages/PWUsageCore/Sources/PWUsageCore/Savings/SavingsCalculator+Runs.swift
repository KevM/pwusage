import Foundation

/// The rate plans and the instant a Savings evaluation prices against.
public struct SavingsRates: Sendable {
    public let actual: RatePeriodResolver
    public let reference: RatePeriodResolver
    public let now: Date

    public init(actual: RatePeriodResolver, reference: RatePeriodResolver, now: Date) {
        self.actual = actual
        self.reference = reference
        self.now = now
    }
}

/// The battery the fixed-rate scenario simulates, and the owner's Powerwall install day when set.
public struct SavingsBattery: Sendable {
    public let battery: SiteBatteryDTO?
    public let startOverride: String?

    public init(battery: SiteBatteryDTO?, startOverride: String?) {
        self.battery = battery
        self.startOverride = startOverride
    }
}

/// Pricing a history a run of billing cycles at a time, so priced cycles can be cached and reused.
extension SavingsCalculator {
    /// Every billing cycle from the one containing the first stored day through the one containing `now`.
    public static func cycles(billingDay: Int, firstDayStart: Date?, now: Date, timeZone: TimeZone) -> [SavingsCycle] {
        let currentCycle = BillingCycle.current(billingDay: billingDay, now: now, timeZone: timeZone)
        return BillingCycle.cycles(
            billingDay: billingDay,
            from: firstDayStart ?? currentCycle.start,
            through: now,
            timeZone: timeZone
        ).map { SavingsCycle(start: $0.start, end: $0.end) }
    }

    /// Prices a run of consecutive `cycles` from the days inside them, one cycle at a time, each with the battery
    /// carry left by the one before. `carry` is the carry after the last day before the run. Pricing a history
    /// in runs, passing each run's last carry on, gives exactly the cycle results of `compute`.
    public static func priceRun(
        days: [EnergyFlowDay],
        cycles: [SavingsCycle],
        carry: SavingsBatteryCarry,
        battery: SavingsBattery,
        rates: SavingsRates
    ) -> [SavingsPricedCycle] {
        let sortedDays = days.sorted { $0.dayStart < $1.dayStart }
        var carry = carry
        var cursor = 0
        var priced: [SavingsPricedCycle] = []
        priced.reserveCapacity(cycles.count)
        for cycle in cycles {
            while cursor < sortedDays.count, sortedDays[cursor].dayStart < cycle.start {
                cursor += 1
            }
            var end = cursor
            while end < sortedDays.count, sortedDays[end].dayStart < cycle.end {
                end += 1
            }
            let built = SavingsScenarioFlows.build(
                days: Array(sortedDays[cursor ..< end]), battery: battery.battery,
                batteryStartOverride: battery.startOverride, carry: carry
            )
            let context = CyclePricingContext(
                scenarios: built.scenarios, actual: rates.actual, reference: rates.reference, now: rates.now
            )
            let result = priceCycle(cycle: (cycle.start, cycle.end), startIndex: 0, context: context)
            carry = built.carry
            priced.append(SavingsPricedCycle(result: result, carry: carry))
            cursor = end
        }
        return priced
    }
}
