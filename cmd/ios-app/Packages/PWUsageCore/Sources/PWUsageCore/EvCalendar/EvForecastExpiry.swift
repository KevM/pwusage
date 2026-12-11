#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

extension EvForecastState {
    /// The forecast and when it counts as made: the server's own time for a loaded one, the save time for a saved
    /// one. Nil with nothing to judge.
    private func judged(now: Date) -> (forecast: EvCalendarForecast, madeAt: Date)? {
        switch self {
        case .unsupported: nil
        case let .loaded(forecast): (forecast, forecast.generatedDate ?? now)
        case let .waiting(saved), let .failed(saved): saved.map { ($0.forecast, $0.savedAt) }
        }
    }

    /// The latest end among the plans the page would show that have run out, for a forecast the app has in hand
    /// and isn't already asking for (loaded, or failed). Nil when nothing has run out, or a request is on its way.
    public func latestExpiredPlan(now: Date) -> Date? {
        switch self {
        case .waiting, .unsupported: return nil
        case .loaded, .failed: break
        }
        guard let (forecast, madeAt) = judged(now: now), forecast.hasCalendars else { return nil }
        return forecast.vehicles.filter(SmartShiftAnswerSource.showsPlan)
            .compactMap { forecast.planExpiry(for: $0.vehicleJobId, savedAt: madeAt) }
            .filter { $0 <= now }.max()
    }

    /// The earliest moment still ahead at which a plan the page would show runs out.
    public func nextPlanExpiry(now: Date) -> Date? {
        guard let (forecast, madeAt) = judged(now: now), forecast.hasCalendars else { return nil }
        return forecast.vehicles.filter(SmartShiftAnswerSource.showsPlan)
            .compactMap { forecast.planExpiry(for: $0.vehicleJobId, savedAt: madeAt) }
            .filter { $0 > now }.min()
    }
}
