import Foundation
import PWUsageCore

/// What the page shows for the open job: its own shape while the answer isn't known, the answer, or the
/// answer's "can't compare" explanation.
enum SmartShiftPageContent: Equatable {
    case loading
    case answer(SmartShiftAnswer)
    case blocked(SmartShiftAnswer)

    /// An answer that isn't known yet (a car still waiting for its plan) is loading, whatever the estimate says.
    /// Only an estimate holds back for stale observations; a server plan is shown at once.
    static func resolve(_ priced: SmartShiftPricedJob, refreshSettled: Bool, billUnavailable: Bool) -> Self {
        guard let answer = priced.answer, priced.source != .waiting else { return .loading }
        if priced.source == .estimate, waitsForFreshObservations(
            unavailableReason: priced.evaluation?.result.unavailableReason,
            refreshSettled: refreshSettled, billUnavailable: billUnavailable) {
            return .loading
        }
        return answer.headline == SmartShiftAnswer.cannotCompareHeadline ? .blocked(answer) : .answer(answer)
    }

    /// While a foreground/sign-in refresh is still importing today's history, hold back the
    /// stale-observations warning so it doesn't flash over readings about to be replaced.
    static func waitsForFreshObservations(
        unavailableReason: LoadTimingForecastEstimator.UnavailableReason?,
        refreshSettled: Bool,
        billUnavailable: Bool
    ) -> Bool {
        unavailableReason == .staleBalance && !refreshSettled && !billUnavailable
    }
}

/// Which details the sheet opens: a server plan's numbers, an estimate's tiles and chart, or, when there is
/// no verdict to explain, only where the data comes from.
enum SmartShiftDetailsKind: Equatable {
    case plan(EvVehicleChargePlan)
    case estimate
    case dataOnly

    static func resolve(plan: EvVehicleChargePlan?, hasVerdict: Bool) -> Self {
        if let plan { return .plan(plan) }
        return hasVerdict ? .estimate : .dataOnly
    }
}

/// A request that one sheet makes of another, held until the first has gone: a sheet can't close and open
/// another in one step.
struct SmartShiftSheetHandoff: Equatable {
    private var isPending = false

    mutating func request() { isPending = true }

    /// True once per request.
    mutating func take() -> Bool {
        defer { isPending = false }
        return isPending
    }
}

/// The car whose charge sheet is open, fixed when it opened so a switch of job can't change it.
struct SmartShiftCarSheetTarget: Identifiable, Equatable {
    let id: String
    let shownCharge: Double?

    /// The target while its car is still among the jobs, else nil (the sheet closes).
    func staying(jobIDs: [String]) -> Self? { jobIDs.contains(id) ? self : nil }
}
