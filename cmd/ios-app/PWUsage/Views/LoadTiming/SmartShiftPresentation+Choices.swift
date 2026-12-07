import Foundation
import PWUsageCore

extension SmartShiftPresentation.Context {
    var title: String {
        let jobName = profile.name
        if isNow {
            return String(localized: "smartShift.title.now", defaultValue: "\(jobName) now")
        }
        let time = when(comparison.recommendedStart)
        return String(localized: "smartShift.title.timed", defaultValue: "\(jobName) \(time)")
    }

    var subtitle: String {
        if claimsSaving {
            let amount = money(comparison.savings)
            return String(localized: "smartShift.subtitle.saving",
                          defaultValue: "About \(amount) cheaper than now")
        }
        switch comparison.safety {
        case .nowSafe:
            return String(localized: "smartShift.subtitle.noCheaperToday",
                          defaultValue: "No cheaper time today")
        case .nowUnsafe(let key):
            let more = money(max(0, comparison.recommendedCost - comparison.costNow))
            let period = name(key)
            return String(localized: "smartShift.subtitle.moreExpensiveButSafe",
                          defaultValue: "About \(more) more than now, but it won't leave \(period) short")
        case .noSafeStart(let key):
            let period = name(key)
            return String(localized: "smartShift.subtitle.leastRisky",
                          defaultValue: "The least risky time, but a cloudy week could still leave \(period) short")
        }
    }

    func runKwh(_ lane: LoadTimingForecastEstimator.BalanceLane, for id: SmartShiftChoiceID) -> Double {
        let end = id == .now ? lane.projectedAfterStartNowKwh : lane.projectedAfterRecommendedKwh
        return max(lane.projectedKwh - end, 0)
    }

    var choices: [SmartShiftChoice] {
        let nowLabel = String(localized: "smartShift.choice.now", defaultValue: "Now")
        let nowChoice = SmartShiftChoice(id: .now, label: nowLabel, price: money(comparison.costNow),
                                         caption: caption(for: .now))
        guard !isNow else { return [nowChoice] }
        let recommendedLabel = when(comparison.recommendedStart, capitalized: true)
        return [SmartShiftChoice(id: .recommended, label: recommendedLabel,
                                 price: money(comparison.recommendedCost), caption: caption(for: .recommended)),
                nowChoice]
    }

    func caption(for id: SmartShiftChoiceID) -> String {
        let shares = comparison.lanes.map { (name: name($0.periodKey), kwh: runKwh($0, for: id)) }
            .filter { $0.kwh > 0 }.sorted { $0.kwh > $1.kwh }
        let total = shares.reduce(0) { $0 + $1.kwh }
        guard let first = shares.first, total > 0 else { return "" }
        let firstName = first.name
        if first.kwh / total >= 0.95 {
            return String(localized: "smartShift.choice.caption.all",
                          defaultValue: "All \(firstName)")
        }
        if first.kwh / total > 0.5 {
            return String(localized: "smartShift.choice.caption.mostly",
                          defaultValue: "Mostly \(firstName)")
        }
        guard shares.count > 1 else {
            return String(localized: "smartShift.choice.caption.all",
                          defaultValue: "All \(firstName)")
        }
        let secondName = shares[1].name
        return String(localized: "smartShift.choice.caption.firstAndSecond",
                      defaultValue: "\(firstName) and \(secondName)")
    }
}
