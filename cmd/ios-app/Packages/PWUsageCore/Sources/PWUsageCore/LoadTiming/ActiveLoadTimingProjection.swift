import Foundation

/// Pure projection for the active tariff label and active-period Load Timing state, matching
/// `getCurrentTariffLabel` and the web `SiteStore` derivation (`deriveLoadHeadroom` in
/// `cmd/next-app/src/lib/site-store/derive.ts`).
public enum ActiveLoadTimingProjection {
    public struct CycleBalanceSnapshot: Equatable, Sendable {
        public let periods: [Period]
        public let energyDataThrough: Date?
        public let cycleStart: Date?
        public let cycleEnd: Date?
        /// True when `energyDataThrough` is guaranteed to come from the same snapshot as `periods`
        /// (allowing incremental today-delta merges without dropping or double-counting samples).
        public let hasVerifiedWatermark: Bool

        public init(
            periods: [Period],
            energyDataThrough: Date?,
            cycleStart: Date? = nil,
            cycleEnd: Date? = nil,
            hasVerifiedWatermark: Bool = true
        ) {
            self.periods = periods
            self.energyDataThrough = energyDataThrough
            self.cycleStart = cycleStart
            self.cycleEnd = cycleEnd
            self.hasVerifiedWatermark = hasVerifiedWatermark
        }

        public init(bill: MobileBillResponse) {
            periods = bill.currentBill.periods
            cycleStart = bill.currentBill.cycleStart
            cycleEnd = bill.currentBill.cycleEnd
            if let observed = bill.outlook?.observedThrough {
                // Server `buildBillOutlook` sets `observedThrough` to `lastSample + 5m` (exclusive end).
                let inclusiveObserved = observed.addingTimeInterval(-EnergyFlowDay.slotSeconds)
                energyDataThrough = bill.sources.energyDataThrough.map { min($0, inclusiveObserved) }
                    ?? inclusiveObserved
                hasVerifiedWatermark = true
            } else {
                energyDataThrough = bill.sources.energyDataThrough
                hasVerifiedWatermark = bill.revision != nil
            }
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
        let activeWindow = request.activeMatch.window
        let periodName = activeWindow.effectivePeriodKey
        let buyRate = activeWindow.buyRate
        let sellRate = activeWindow.sellRate
        guard buyRate.isFinite, sellRate.isFinite else { return nil }

        let base = resolveCycleBase(
            cycleBalance: request.cycleBalance,
            activeWindow: activeWindow,
            billingDay: request.billingDay,
            timeZone: request.resolver.siteTimeZone,
            now: request.now
        )
        var hasObservation = base.hasObservation
        var balanceKwh = base.balanceKwh
        var energyDataThrough = base.priorThrough

        if base.canMergeTodayDelta,
           let today = request.today, today.status != .missing,
           shouldIncludeToday(today, window: base.window, priorThrough: base.priorThrough,
                              timeZone: request.resolver.siteTimeZone, now: request.now) {
            let delta = todayDelta(
                today: today,
                activeWindow: activeWindow,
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
        let canMergeTodayDelta: Bool
    }

    private static func resolveCycleBase(
        cycleBalance: CycleBalanceSnapshot?,
        activeWindow: TimePeriodWindowInput,
        billingDay: Int?,
        timeZone: TimeZone,
        now: Date
    ) -> CycleBase {
        let fallbackWindow = billingDay.map { day -> DateInterval in
            let cycle = BillingCycle.current(billingDay: day, now: now, timeZone: timeZone)
            return DateInterval(start: cycle.start, end: cycle.end)
        }
        guard let cycleBalance else {
            return CycleBase(
                hasObservation: false, balanceKwh: 0, priorThrough: nil,
                window: fallbackWindow, canMergeTodayDelta: true
            )
        }
        let resolvedWindow: DateInterval?
        if let start = cycleBalance.cycleStart, let end = cycleBalance.cycleEnd, start < end {
            guard now >= start, now < end else {
                // Bill belongs to an expired cycle; do not carry its balances into the new cycle.
                return CycleBase(
                    hasObservation: false, balanceKwh: 0, priorThrough: nil,
                    window: fallbackWindow, canMergeTodayDelta: true
                )
            }
            resolvedWindow = DateInterval(start: start, end: end)
        } else {
            resolvedWindow = fallbackWindow
        }
        let matching = cycleBalance.periods.filter { periodMatches($0.periodName, window: activeWindow) }
        let balance = matching.reduce(0.0) { $0 - $1.netGridKwh }
        return CycleBase(
            hasObservation: !matching.isEmpty,
            balanceKwh: balance,
            priorThrough: cycleBalance.energyDataThrough,
            window: resolvedWindow,
            canMergeTodayDelta: cycleBalance.hasVerifiedWatermark
        )
    }

    private static func periodMatches(_ billPeriodName: String, window: TimePeriodWindowInput) -> Bool {
        if billPeriodName == window.effectivePeriodKey || billPeriodName == window.touName.rawValue {
            return true
        }
        guard window.periodKey == nil else { return false }
        return normalizedPeriodName(billPeriodName) == window.touName
    }

    /// Mirrors server `normalizeTouName` when an older cached timeline omits `periodKey`.
    private static func normalizedPeriodName(_ raw: String) -> TariffPeriodName? {
        if let exact = TariffPeriodName(rawValue: raw) { return exact }
        let letters = raw.uppercased().filter(\.isLetter)
        switch letters {
        case "PEAK", "ONPEAK": return .onPeak
        case "PARTIALPEAK", "MIDPEAK", "SHOULDER": return .partialPeak
        case "SUPEROFFPEAK": return .superOffPeak
        case "OFFPEAK": return .offPeak
        default: return nil
        }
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
        activeWindow: TimePeriodWindowInput,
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
                  match.window.effectivePeriodKey == activeWindow.effectivePeriodKey else { continue }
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
