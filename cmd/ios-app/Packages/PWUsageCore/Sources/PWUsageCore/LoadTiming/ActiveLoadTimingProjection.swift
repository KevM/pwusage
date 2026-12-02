import Foundation

/// Pure projection for the active tariff label and active-period Load Timing state,
/// matching `getCurrentTariffLabel` and `activeLoadTimingForMobile` on the server.
public enum ActiveLoadTimingProjection {
    public struct CycleBalanceSnapshot: Equatable, Sendable {
        public let periods: [Period]
        public let energyDataThrough: Date?
        public let cycleStart: Date?
        public let cycleEnd: Date?

        public init(
            periods: [Period],
            energyDataThrough: Date?,
            cycleStart: Date? = nil,
            cycleEnd: Date? = nil
        ) {
            self.periods = periods
            self.energyDataThrough = energyDataThrough
            self.cycleStart = cycleStart
            self.cycleEnd = cycleEnd
        }

        public init(bill: MobileBillResponse) {
            periods = bill.currentBill.periods
            energyDataThrough = bill.sources.energyDataThrough
            cycleStart = bill.currentBill.cycleStart
            cycleEnd = bill.currentBill.cycleEnd
        }
    }

    public struct Result: Equatable, Sendable {
        public let activeTariff: String?
        public let activeLoadTiming: ActiveLoadTiming?

        public init(activeTariff: String?, activeLoadTiming: ActiveLoadTiming?) {
            self.activeTariff = activeTariff
            self.activeLoadTiming = activeLoadTiming
        }
    }

    private static let neutralBalanceKwh = 0.1
    private static let slotSeconds = EnergyFlowDay.slotSeconds

    /// Formats the active season and tariff name (`"<Season> - <Tariff>"`) at `now`,
    /// or `nil` when no tariff period resolves.
    public static func activeTariffLabel(
        from timeline: SiteTariffsTimelineResponse,
        at now: Date = .now
    ) -> String? {
        guard let resolver = RatePeriodResolver(timeline: timeline),
              let match = resolver.scheduleMatch(at: now) else {
            return nil
        }
        return formatLabel(match)
    }

    public static func activeLoadTiming(
        from timeline: SiteTariffsTimelineResponse,
        bill: MobileBillResponse? = nil,
        today: SiteDayRecord? = nil,
        billingDay: Int? = nil,
        at now: Date = .now
    ) -> ActiveLoadTiming? {
        activeLoadTiming(
            from: timeline,
            cycleBalance: bill.map(CycleBalanceSnapshot.init(bill:)),
            today: today,
            billingDay: billingDay,
            at: now
        )
    }

    private struct TimingRequest {
        let resolver: RatePeriodResolver
        let activeMatch: RatePeriodResolver.ScheduleMatch
        let cycleBalance: CycleBalanceSnapshot?
        let today: SiteDayRecord?
        let billingDay: Int?
        let now: Date
    }

    private struct BalanceOutcome {
        let periodName: String
        let buyRate: Double
        let sellRate: Double
        let hasObservation: Bool
        let balanceKwh: Double
        let energyDataThrough: Date?
    }

    public static func activeLoadTiming(
        from timeline: SiteTariffsTimelineResponse,
        cycleBalance: CycleBalanceSnapshot?,
        today: SiteDayRecord? = nil,
        billingDay: Int? = nil,
        at now: Date = .now
    ) -> ActiveLoadTiming? {
        guard let resolver = RatePeriodResolver(timeline: timeline),
              let match = resolver.scheduleMatch(at: now) else {
            return nil
        }
        return makeActiveLoadTiming(TimingRequest(
            resolver: resolver,
            activeMatch: match,
            cycleBalance: cycleBalance,
            today: today,
            billingDay: billingDay,
            now: now
        ))
    }

    public static func evaluate(
        from timeline: SiteTariffsTimelineResponse,
        bill: MobileBillResponse? = nil,
        today: SiteDayRecord? = nil,
        billingDay: Int? = nil,
        at now: Date = .now
    ) -> Result {
        guard let resolver = RatePeriodResolver(timeline: timeline),
              let match = resolver.scheduleMatch(at: now) else {
            return Result(activeTariff: nil, activeLoadTiming: nil)
        }
        let timing = makeActiveLoadTiming(TimingRequest(
            resolver: resolver,
            activeMatch: match,
            cycleBalance: bill.map(CycleBalanceSnapshot.init(bill:)),
            today: today,
            billingDay: billingDay,
            now: now
        ))
        return Result(activeTariff: formatLabel(match), activeLoadTiming: timing)
    }

    private static func formatLabel(_ match: RatePeriodResolver.ScheduleMatch) -> String {
        let season = match.season.name.isEmpty ? "Season" : match.season.name
        let tariffName = match.period.name.isEmpty ? "Unknown" : match.period.name
        return "\(season) - \(tariffName)"
    }

    private static func makeActiveLoadTiming(_ request: TimingRequest) -> ActiveLoadTiming? {
        let periodName = request.activeMatch.window.touName.rawValue
        let buyRate = request.activeMatch.window.buyRate
        let sellRate = request.activeMatch.window.sellRate
        guard buyRate.isFinite, sellRate.isFinite else { return nil }

        let base = resolveCycleBase(
            cycleBalance: request.cycleBalance,
            periodName: periodName,
            billingDay: request.billingDay,
            timeZone: request.resolver.siteTimeZone,
            now: request.now
        )
        var hasObservation = base.hasObservation
        var balanceKwh = base.balanceKwh
        var energyDataThrough = base.priorThrough

        if let today = request.today, today.status != .missing,
           shouldIncludeToday(today, window: base.window, priorThrough: base.priorThrough,
                              timeZone: request.resolver.siteTimeZone, now: request.now) {
            let delta = todayDelta(
                today: today,
                periodName: periodName,
                resolver: request.resolver,
                after: base.priorThrough,
                window: base.window
            )
            if delta.hasObservation {
                hasObservation = true
                balanceKwh += delta.balanceKwh
            }
            if let todayThrough = delta.latestThrough,
               todayThrough > (energyDataThrough ?? .distantPast) {
                energyDataThrough = todayThrough
            }
        }

        return classifyTiming(BalanceOutcome(
            periodName: periodName,
            buyRate: buyRate,
            sellRate: sellRate,
            hasObservation: hasObservation,
            balanceKwh: balanceKwh,
            energyDataThrough: energyDataThrough
        ))
    }

    private struct CycleBase {
        let hasObservation: Bool
        let balanceKwh: Double
        let priorThrough: Date?
        let window: DateInterval?
    }

    private static func resolveCycleBase(
        cycleBalance: CycleBalanceSnapshot?,
        periodName: String,
        billingDay: Int?,
        timeZone: TimeZone,
        now: Date
    ) -> CycleBase {
        let fallbackWindow = billingDay.map { day -> DateInterval in
            let cycle = BillingCycle.current(billingDay: day, now: now, timeZone: timeZone)
            return DateInterval(start: cycle.start, end: cycle.end)
        }
        guard let cycleBalance else {
            return CycleBase(hasObservation: false, balanceKwh: 0, priorThrough: nil, window: fallbackWindow)
        }
        if let start = cycleBalance.cycleStart, let end = cycleBalance.cycleEnd, start < end {
            guard now >= start, now < end else {
                // Bill belongs to an expired cycle; do not carry its balances into the new cycle.
                return CycleBase(hasObservation: false, balanceKwh: 0, priorThrough: nil, window: fallbackWindow)
            }
            let matching = cycleBalance.periods.filter { $0.periodName == periodName }
            let balance = matching.reduce(0.0) { $0 - $1.netGridKwh }
            return CycleBase(
                hasObservation: !matching.isEmpty,
                balanceKwh: balance,
                priorThrough: cycleBalance.energyDataThrough,
                window: DateInterval(start: start, end: end)
            )
        }
        let matching = cycleBalance.periods.filter { $0.periodName == periodName }
        let balance = matching.reduce(0.0) { $0 - $1.netGridKwh }
        return CycleBase(
            hasObservation: !matching.isEmpty,
            balanceKwh: balance,
            priorThrough: cycleBalance.energyDataThrough,
            window: fallbackWindow
        )
    }

    private static func shouldIncludeToday(
        _ today: SiteDayRecord,
        window: DateInterval?,
        priorThrough: Date?,
        timeZone: TimeZone,
        now: Date
    ) -> Bool {
        if window != nil || priorThrough != nil { return true }
        return SiteTimeZone(timeZone).localDayString(for: now) == today.day
    }

    private struct TodayDelta {
        let hasObservation: Bool
        let balanceKwh: Double
        let latestThrough: Date?
    }

    private static func todayDelta(
        today: SiteDayRecord,
        periodName: String,
        resolver: RatePeriodResolver,
        after priorThrough: Date?,
        window: DateInterval?
    ) -> TodayDelta {
        var hasObservation = false
        var balanceKwh = 0.0
        var latestThrough: Date?

        for slot in today.gridWh.indices {
            let slotTime = today.dayStart.addingTimeInterval(TimeInterval(slot) * slotSeconds)
            if let window, slotTime < window.start || slotTime >= window.end { continue }

            let hasAnyReading = hasReading(today, at: slot)
            if hasAnyReading {
                latestThrough = slotTime
            }

            if let priorThrough, slotTime <= priorThrough { continue }
            guard let gridWh = today.gridWh[slot], gridWh.isFinite else { continue }
            guard let match = resolver.scheduleMatch(at: slotTime),
                  match.window.touName.rawValue == periodName else { continue }
            hasObservation = true
            balanceKwh += -gridWh / 1000
        }

        return TodayDelta(hasObservation: hasObservation, balanceKwh: balanceKwh, latestThrough: latestThrough)
    }

    private static func hasReading(_ day: SiteDayRecord, at slot: Int) -> Bool {
        let series = [day.solarWh, day.loadWh, day.gridWh, day.batteryWh]
        return series.contains { slot < $0.count && ($0[slot]?.isFinite ?? false) }
    }

    private static func classifyTiming(_ outcome: BalanceOutcome) -> ActiveLoadTiming {
        guard outcome.hasObservation else {
            return ActiveLoadTiming(
                periodName: outcome.periodName,
                buyRate: outcome.buyRate,
                sellRate: outcome.sellRate,
                marginalCost: outcome.buyRate,
                basis: "unobserved",
                balanceKwh: nil,
                energyDataThrough: outcome.energyDataThrough
            )
        }

        let normalized = outcome.balanceKwh == 0 ? 0 : outcome.balanceKwh
        let basis: String
        let marginalCost: Double
        if abs(normalized) < neutralBalanceKwh {
            basis = "neutral"
            marginalCost = outcome.buyRate
        } else if normalized > 0 {
            basis = "sell"
            marginalCost = outcome.sellRate
        } else {
            basis = "buy"
            marginalCost = outcome.buyRate
        }

        return ActiveLoadTiming(
            periodName: outcome.periodName,
            buyRate: outcome.buyRate,
            sellRate: outcome.sellRate,
            marginalCost: marginalCost,
            basis: basis,
            balanceKwh: normalized,
            energyDataThrough: outcome.energyDataThrough
        )
    }
}
