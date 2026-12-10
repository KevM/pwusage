#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// Where the calendar forecast stands for the current home.
public enum EvForecastState: Equatable, Sendable {
    /// No calendar API, such as the demo.
    case unsupported
    case waiting(saved: EvPlanSnapshot?)
    case loaded(EvCalendarForecast)
    case failed(saved: EvPlanSnapshot?)

    /// The loaded forecast, or the saved one while waiting or after a failure.
    public var forecast: EvCalendarForecast? {
        switch self {
        case .unsupported: nil
        case let .waiting(saved), let .failed(saved): saved?.forecast
        case let .loaded(forecast): forecast
        }
    }
}

/// Which answer a job's page shows.
public enum SmartShiftAnswerSource: Equatable, Sendable {
    case plan(EvVehicleChargePlan)
    case estimate
    case waiting

    /// Statuses whose plan drives the headline even without a planned charge.
    private static let headlineStatuses: Set<String> = [
        "covered", "no_driving", "insufficient_time", "exceeds_capacity"
    ]

    /// A car is matched to its plan by `vehicleJobId == job.id` only. A car with no plan never borrows another's.
    public static func resolve(job: LoadProfile, state: EvForecastState, now: Date) -> Self {
        guard job.kind == .car else { return .estimate }
        switch state {
        case .unsupported:
            return .estimate
        case let .loaded(forecast):
            return answer(from: forecast, job: job)
        case let .waiting(saved):
            guard let saved else { return .waiting }
            if !saved.forecast.hasCalendars { return .estimate }
            guard saved.isUsable(for: job.id, now: now) else { return .waiting }
            return answer(from: saved.forecast, job: job)
        case let .failed(saved):
            guard let saved, saved.isUsable(for: job.id, now: now) else { return .estimate }
            return answer(from: saved.forecast, job: job)
        }
    }

    private static func answer(from forecast: EvCalendarForecast, job: LoadProfile) -> Self {
        guard forecast.hasCalendars,
              let plan = forecast.vehicles.first(where: { $0.vehicleJobId == job.id })
        else { return .estimate }
        return plan.charge1 != nil || headlineStatuses.contains(plan.status) ? .plan(plan) : .estimate
    }
}
