import Foundation
import PWUsageCore

/// One job priced for a pass: which answer it shows, the on-device evaluation behind it, and the answer
/// itself. `answer` is nil while the first answer isn't known, so the page waits rather than showing one
/// calculation and then another.
struct SmartShiftPricedJob: Equatable {
    let source: SmartShiftAnswerSource
    let evaluation: SmartShiftEvaluation
    let answer: SmartShiftAnswer?

    /// The server plan behind the answer, when that is what it shows.
    var plan: EvVehicleChargePlan? {
        if case let .plan(plan) = source { plan } else { nil }
    }
}

/// Prices every job the same way: a car from its own server plan (never another car's), anything else, and a
/// car without a usable plan, from the on-device estimate. The title menu needs each job's line whichever one
/// is open, so a blocked open job doesn't stop the others being priced.
struct SmartShiftJobPricing {
    /// One evaluator per pass, so every job shares the projection's plan.
    let evaluate: (LoadProfile) -> SmartShiftEvaluation
    let screen: SmartShiftPresentation.ScreenInputs
    let refreshUnavailable: Bool
    let forecastState: EvForecastState
    let now: Date

    func price(_ job: LoadProfile) -> SmartShiftPricedJob {
        let evaluation = evaluate(job)
        let source = SmartShiftAnswerSource.resolve(job: job, state: forecastState, now: now)
        return SmartShiftPricedJob(source: source, evaluation: evaluation, answer: answer(job, source, evaluation))
    }

    func priceAll(_ jobs: [LoadProfile]) -> [String: SmartShiftPricedJob] {
        Dictionary(jobs.map { ($0.id, price($0)) }, uniquingKeysWith: { first, _ in first })
    }

    private func answer(_ job: LoadProfile, _ source: SmartShiftAnswerSource,
                        _ evaluation: SmartShiftEvaluation) -> SmartShiftAnswer? {
        switch source {
        case .waiting:
            return nil
        case let .plan(plan):
            let forecast = forecastState.forecast
            // The planner's own count of trips it planned for, so the wording never waits on the trips list.
            let trips = plan.dailyTotals.reduce(0) { $0 + $1.tripCount }
            return SmartShiftAnswer.plan(
                plan, plannedTripCount: trips, currencyCode: forecast?.currencyCode ?? screen.currencyCode,
                timeZoneID: forecast?.timeZone ?? screen.timeZone, now: now)
        case .estimate:
            return SmartShiftAnswer.estimate(
                profile: job, result: evaluation.result, forecast: evaluation.forecast,
                refreshUnavailable: refreshUnavailable, inputs: screen)
        }
    }
}

/// When the page re-evaluates itself without being asked: the recommended start arriving, a rate period
/// changing, or a planned charge starting or ending.
enum SmartShiftRefreshTimes {
    static func next(comparison: LoadTimingForecastEstimator.Comparison?, plan: EvVehicleChargePlan?,
                     now: Date) -> Date? {
        let charges = [plan?.charge1, plan?.charge2].compactMap(\.self).flatMap { [$0.startAt, $0.endAt] }
        let planTimes = charges.compactMap(EvCalendarDateFormatting.parseISO).filter { $0 > now }
        let comparisonTime = SmartShiftPresentation.nextRefresh(comparison: comparison, now: now)
        return (planTimes + [comparisonTime].compactMap(\.self)).min()
    }
}
