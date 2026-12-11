import Foundation
import PWUsageCore

/// One job priced for a pass: which answer it shows, the on-device evaluation behind it, and the answer
/// itself. `answer` is nil while the first answer isn't known, so the page waits rather than showing one
/// calculation and then another. `evaluation` is nil when the answer doesn't come from the estimate (a server
/// plan, or still waiting): the estimate is the costly part, so it only runs when something needs it.
struct SmartShiftPricedJob: Equatable {
    let source: SmartShiftAnswerSource
    let evaluation: SmartShiftEvaluation?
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
    /// The saved trips, for telling "trips we couldn't place" from a calendar with nothing on it.
    var evTrips: [EvSavedTrip] = []
    /// Whether the trips have loaded for this forecast. "Nothing on your calendar" is claimed only when they
    /// have: an empty list that hasn't loaded yet, or failed to, says nothing.
    var tripsAreKnown = true
    /// The last attempt to refresh the car forecast failed, so an expired plan gives way to the estimate.
    var refreshFailed = false

    func price(_ job: LoadProfile) -> SmartShiftPricedJob {
        let source = SmartShiftAnswerSource.resolve(
            job: job, state: forecastState, now: now, refreshFailed: refreshFailed)
        guard source == .estimate else {
            return SmartShiftPricedJob(source: source, evaluation: nil, answer: answer(job, source, nil))
        }
        let evaluation = evaluate(job)
        return SmartShiftPricedJob(source: source, evaluation: evaluation, answer: answer(job, source, evaluation))
    }

    func priceAll(_ jobs: [LoadProfile]) -> [String: SmartShiftPricedJob] {
        Dictionary(jobs.map { ($0.id, price($0)) }, uniquingKeysWith: { first, _ in first })
    }

    private func answer(_ job: LoadProfile, _ source: SmartShiftAnswerSource,
                        _ evaluation: SmartShiftEvaluation?) -> SmartShiftAnswer? {
        switch source {
        case .waiting:
            return nil
        case let .plan(plan):
            let forecast = forecastState.forecast
            // The planner's own count of trips it planned for, so the wording never waits on the trips list.
            let trips = plan.dailyTotals.reduce(0) { $0 + $1.tripCount }
            let unlocated = EvTripSummary(trips: evTrips, jobID: job.id, now: now).unlocatedCount
            return SmartShiftAnswer.plan(
                plan, plannedTripCount: trips, unlocatedTripCount: unlocated, tripsAreKnown: tripsAreKnown,
                currencyCode: forecast?.currencyCode ?? screen.currencyCode,
                timeZoneID: forecast?.timeZone ?? screen.timeZone, now: now)
        case .estimate:
            guard let evaluation else { return nil }
            return SmartShiftAnswer.estimate(
                profile: job, result: evaluation.result, forecast: evaluation.forecast,
                refreshUnavailable: refreshUnavailable, inputs: screen)
        }
    }
}

/// When the page re-evaluates itself without being asked: the recommended start arriving, a rate period
/// changing, a planned charge starting or ending, or a plan running out (`planExpiry`: a charge window's end,
/// or a new day in the site's zone), which also fetches a new plan.
enum SmartShiftRefreshTimes {
    static func next(comparison: LoadTimingForecastEstimator.Comparison?, plan: EvVehicleChargePlan?,
                     planExpiry: Date? = nil, now: Date) -> Date? {
        let charges = [plan?.charge1, plan?.charge2].compactMap(\.self).flatMap { [$0.startAt, $0.endAt] }
        let planTimes = charges.compactMap(EvCalendarDateFormatting.parseISO).filter { $0 > now }
        let comparisonTime = SmartShiftPresentation.nextRefresh(comparison: comparison, now: now)
        return (planTimes + [comparisonTime, planExpiry.flatMap { $0 > now ? $0 : nil }].compactMap(\.self)).min()
    }
}
