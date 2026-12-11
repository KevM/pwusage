import Foundation
import PWUsageCore

extension SmartShiftAnswer {
    /// The on-device answer for any job. `nil` while the solar forecast is still loading.
    static func estimate(profile: LoadProfile, result: LoadTimingForecastEstimator.Result,
                         forecast: ForecastAvailability, refreshUnavailable: Bool,
                         inputs: SmartShiftPresentation.ScreenInputs) -> SmartShiftAnswer? {
        if let blocked = blockedAnswer(profile: profile, result: result, refreshUnavailable: refreshUnavailable,
                                       inputs: inputs) {
            return blocked
        }
        if forecast == .loading { return nil }
        guard let comparison = result.comparison else { return blocked("Check back in a little while.") }
        let context = SmartShiftPresentation.Context(
            profile: profile, comparison: comparison, timing: inputs.timing, now: inputs.now,
            billingCycleEnd: inputs.billingCycleEnd, currencyCode: inputs.currencyCode, timeZone: inputs.timeZone)
        let verb = profile.kind == .car ? "Plug in" : context.verb

        if case .noSafeStart = comparison.safety {
            return later(verb: verb, context: context,
                         detail: "The least risky time. A cloudy week could still cost you more.")
        }
        if context.isNow {
            return SmartShiftAnswer(headline: "\(verb) now", detail: "No cheaper time today", menuLine: "Now")
        }
        if context.prefersNowOverTomorrow {
            let minor = LoadTimingForecastEstimator.currencyMinorUnit(inputs.currencyCode)
            return SmartShiftAnswer(
                headline: "\(verb) now",
                detail: comparison.savings >= minor
                    ? "Waiting until tomorrow only saves about \(context.money(comparison.savings))"
                    : "No cheaper time today",
                menuLine: "Now")
        }
        if context.claimsSaving {
            var answer = later(verb: verb, context: context, detail: nil)
            answer.savings = "Save about \(context.money(comparison.savings))"
            return answer
        }
        // The safety rule picked a dearer start.
        var protects = "protects your energy"
        if case .nowUnsafe(let key) = comparison.safety { protects = "protects your \(context.name(key)) energy" }
        let extra = comparison.recommendedCost - comparison.costNow
        let minor = LoadTimingForecastEstimator.currencyMinorUnit(inputs.currencyCode)
        let detail = extra >= minor
            ? "Costs about \(context.money(extra)) more than now, but \(protects)"
            : context.capitalized(protects)
        return later(verb: verb, context: context, detail: detail)
    }

    private static func later(verb: String, context: SmartShiftPresentation.Context,
                              detail: String?) -> SmartShiftAnswer {
        let when = context.when(context.comparison.recommendedStart)
        // The menu's line is short, with no "at": "Today 4:30 PM", "Tomorrow 4:30 PM".
        let menu = when.hasPrefix("at ")
            ? "Today \(when.dropFirst(3))" : context.capitalized(when.replacingOccurrences(of: " at ", with: " "))
        if context.isNow {
            return SmartShiftAnswer(headline: "\(verb) now", detail: detail, menuLine: "Now")
        }
        return SmartShiftAnswer(headline: "\(verb) \(when)", detail: detail, menuLine: menu)
    }

    private static func blockedAnswer(profile: LoadProfile, result: LoadTimingForecastEstimator.Result,
                                      refreshUnavailable: Bool,
                                      inputs: SmartShiftPresentation.ScreenInputs) -> SmartShiftAnswer? {
        if refreshUnavailable { return blocked("Smart Shift couldn't refresh, so this could be out of date.") }
        if !inputs.timing.hasTariff { return blocked("Add a rate plan so Smart Shift can compare costs.") }
        switch result.unavailableReason {
        case .none:
            return nil
        case .staleBalance:
            return blocked("Your energy data is more than an hour old.")
        case .missingTariff:
            return blocked("Add a rate plan so Smart Shift can compare costs.")
        case .incompleteBalance:
            return blocked("Some of this bill's energy data is missing.")
        case .noFittingRun:
            if let hours = SmartShiftPresentation.durationHours(of: profile),
               inputs.now.addingTimeInterval(hours * 3600) > inputs.billingCycleEnd {
                return blocked("This job would run past the end of this bill.")
            }
            return blocked("This job is longer than Smart Shift can plan for right now.")
        case .noEnergyNeeded:
            return SmartShiftAnswer(headline: alreadyChargedHeadline, detail: "Your car is at its target.",
                                    menuLine: "No charge needed")
        case .invalidInput, .incompleteCoverage, .incompleteContext:
            return blocked("Check back in a little while.")
        }
    }
}
