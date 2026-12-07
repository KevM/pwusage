import Foundation
import PWUsageCore

extension SmartShiftPresentation.Context {
    var rateBars: [SmartShiftBar] {
        let indexed: [(offset: Int, bar: SmartShiftBar)] = comparison.lanes.enumerated().map {
            (offset: $0.offset, bar: bar($0.element))
        }
        let sorted = indexed.sorted { left, right in
            if left.bar.buyRate == right.bar.buyRate { return left.offset < right.offset }
            return left.bar.buyRate > right.bar.buyRate
        }
        return sorted.map(\.bar)
    }

    func bar(_ lane: LoadTimingForecastEstimator.BalanceLane) -> SmartShiftBar {
        SmartShiftBar(periodKey: lane.periodKey, name: name(lane.periodKey), rate: rate(lane.periodKey, sell: false),
                      buyRate: rateValue(lane.periodKey, sell: false) ?? 0,
                      baselinePosition: EnergyBalanceAxis.position(forBank: lane.projectedKwh),
                      recommended: barState(lane, for: .recommended), now: barState(lane, for: .now))
    }

    func barState(_ lane: LoadTimingForecastEstimator.BalanceLane, for id: SmartShiftChoiceID) -> SmartShiftBarState {
        let energy = runKwh(lane, for: id)
        let end = id == .now ? lane.projectedAfterStartNowKwh : lane.projectedAfterRecommendedKwh
        let rounded = SmartShiftPresentation.roundedKwh(energy)
        let totalLabel = SmartShiftPresentation.endLabel(end)
        return SmartShiftBarState(
            runKwh: energy, totalPosition: EnergyBalanceAxis.position(forBank: end),
            runLabel: rounded > 0
                ? String(localized: "smartShift.bar.runLabel",
                         defaultValue: "+\(rounded, format: .number.grouping(.never))")
                : nil,
            total: totalLabel,
            explanation: explanation(lane, for: id, energy: rounded, total: totalLabel))
    }

    private func explanation(_ lane: LoadTimingForecastEstimator.BalanceLane, for id: SmartShiftChoiceID,
                             energy: Int, total: String) -> String {
        let period = name(lane.periodKey)
        guard energy > 0 else {
            return String(localized: "smartShift.bar.explanation.noRun",
                          defaultValue: "\(period): \(total). This job adds nothing here.")
        }
        let without = SmartShiftPresentation.endLabel(lane.projectedKwh)
        let draws = id == .now ? nowDraws : laterDraws
        guard let draw = draws.first(where: { $0.key == lane.periodKey }) else {
            return String(localized: "smartShift.bar.explanation.withJob",
                          defaultValue: "\(period): \(without) without this job, \(total) with it.")
        }
        let usesBank = draw.fromBank >= 0.05
        let buys = draw.kwh - draw.fromBank >= 0.05
        if usesBank, buys {
            let buyRate = rate(draw.key, sell: false)
            return String(localized: "smartShift.bar.explanation.usesBankBuysRest",
                          defaultValue: """
                          \(period): \(without) without this job, \(total) with it. \
                          It uses the bank, then buys the rest at \(buyRate).
                          """)
        }
        if usesBank {
            let sellRate = rate(draw.key, sell: true)
            return String(localized: "smartShift.bar.explanation.usesBank",
                          defaultValue: """
                          \(period): \(without) without this job, \(total) with it. \
                          It uses the bank, which costs only the \(sellRate) credit.
                          """)
        }
        let buyRate = rate(draw.key, sell: false)
        return String(localized: "smartShift.bar.explanation.bought",
                      defaultValue: """
                      \(period): \(without) without this job, \(total) with it. \
                      It's bought at \(buyRate).
                      """)
    }
}
