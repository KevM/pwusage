@testable import PWUsageCore
import Testing

@Suite("Bill pricing")
struct BillPricingTests {
    private func bucket(_ gridWh: Double, buy: Double, sell: Double, period: String,
                        plan: String = "Time of use") -> BillUsageBucket {
        .init(planName: plan, periodName: period, buyRate: buy, sellRate: sell, gridWh: gridWh, loadWh: 0, solarWh: 0)
    }

    /// The same rows as `bill-pricing-wasm.test.ts`, which checks the Wasm build against TypeScript.
    @Test func eachPeriodSettlesItsNetAtTheRatesThatProducedIt() {
        let costs = BillPricing.costs([
            bucket(3000, buy: 0.4, sell: 0.1, period: "Peak"),
            bucket(1000, buy: 0.2, sell: 0.05, period: "Peak"),
            bucket(-2000, buy: 0.3, sell: 0.08, period: "Peak"),
            bucket(1000, buy: 0.4, sell: 0.1, period: "Off peak"),
            bucket(-3000, buy: 0.3, sell: -0.08, period: "Off peak")
        ])
        // Peak nets 2 kWh of imports, split by share; Off peak nets 2 kWh of exports, sold at |sell|.
        let expected = [0.6, 0.1, 0, 0, -0.16]
        #expect(costs.count == expected.count)
        for (cost, want) in zip(costs, expected) {
            #expect(abs(cost - want) < 1e-9)
        }
    }

    @Test func periodsOnDifferentPlansDoNotNet() {
        let costs = BillPricing.costs([
            bucket(1000, buy: 0.4, sell: 0.1, period: "Peak", plan: "A"),
            bucket(-1000, buy: 0.4, sell: 0.1, period: "Peak", plan: "B")
        ])
        #expect(abs(costs[0] - 0.4) < 1e-9)
        #expect(abs(costs[1] - -0.1) < 1e-9)
    }

    @Test func missingNamesGroupAsUnknown() {
        let costs = BillPricing.costs([
            bucket(1000, buy: 0.4, sell: 0.1, period: "", plan: ""),
            bucket(-1000, buy: 0.4, sell: 0.1, period: "Unknown", plan: "Unknown")
        ])
        #expect(costs == [0, 0])
    }
}
