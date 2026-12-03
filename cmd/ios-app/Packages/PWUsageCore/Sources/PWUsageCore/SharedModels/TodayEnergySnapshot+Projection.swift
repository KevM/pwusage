import Foundation

extension TodayEnergySnapshot {
    public struct SiteMetadata: Equatable, Sendable {
        public let id: String
        public let name: String
        public let timezone: String
        public let currency: String

        public init(id: String, name: String, timezone: String, currency: String = "USD") {
            self.id = id
            self.name = name
            self.timezone = timezone
            self.currency = currency
        }
    }

    public struct Inputs: Equatable, Sendable {
        public let site: SiteMetadata
        public let day: SiteDayRecord?
        public let power: MobileLivePowerResponse?
        public let timeline: SiteTariffsTimelineResponse?
        public let solarForecast: [SolarForecastInterval]?
        public let now: Date
        public let fetchedAt: Date

        public init(
            site: SiteMetadata,
            day: SiteDayRecord?,
            power: MobileLivePowerResponse? = nil,
            timeline: SiteTariffsTimelineResponse? = nil,
            solarForecast: [SolarForecastInterval]? = nil,
            now: Date = .now,
            fetchedAt: Date? = nil
        ) {
            self.site = site
            self.day = day
            self.power = power
            self.timeline = timeline
            self.solarForecast = solarForecast
            self.now = now
            self.fetchedAt = fetchedAt ?? now
        }
    }

    /// Assembles a widget/home `TodayEnergySnapshot` from local primitives, deriving totals,
    /// active tariff label, today's cost, SoC (with `SiteDayRecord` fallback), and sparkline flow data.
    public static func make(_ inputs: Inputs) -> Self {
        let site = inputs.site
        let now = inputs.now
        let localDate = localDate(now, timezone: site.timezone)
        let activeDay = inputs.day.flatMap { $0.day == localDate ? $0 : nil }
        let summary = activeDay.map(TodayEnergySummary.init(day:))
        let activeTariff = inputs.timeline.flatMap {
            ActiveLoadTimingProjection.activeTariffLabel(from: $0, at: now)
        }
        let energy = summary?.todayEnergy(activeTariff: activeTariff) ?? TodayEnergy(
            localDate: localDate,
            homeKwh: 0,
            solarKwh: 0,
            gridNetKwh: 0,
            batteryNetKwh: 0,
            activeTariff: activeTariff,
            todayComplete: false,
            energyDataThrough: nil
        )
        let resolvedZone = TimeZone(identifier: site.timezone)
        let todayCost: TodayEnergyCost? = if let activeDay, let timeline = inputs.timeline, let resolvedZone {
            TodayCostCalculator.cost(
                day: activeDay,
                timeline: timeline,
                currency: site.currency,
                timeZone: resolvedZone
            )
        } else {
            nil
        }

        let (soc, socAt) = resolveStateOfCharge(power: inputs.power, summary: summary, at: now)
        let flowDay = activeDay.flatMap(EnergyFlowDay.init(record:))
        let filteredForecast = filterForecast(inputs.solarForecast, for: now, in: resolvedZone)

        return Self(
            siteID: site.id,
            siteName: site.name,
            timezone: site.timezone,
            fetchedAt: inputs.fetchedAt,
            energy: energy,
            todayCost: todayCost,
            batteryStateOfCharge: soc,
            batteryStateOfChargeAt: socAt,
            flowDay: flowDay,
            solarForecast: filteredForecast
        )
    }

    public static func make(
        site: SiteMetadata,
        day: SiteDayRecord?,
        power: MobileLivePowerResponse? = nil,
        timeline: SiteTariffsTimelineResponse? = nil,
        now: Date = .now
    ) -> Self {
        make(Inputs(site: site, day: day, power: power, timeline: timeline, now: now))
    }

    private static func resolveStateOfCharge(
        power: MobileLivePowerResponse?,
        summary: TodayEnergySummary?,
        at now: Date
    ) -> (Double?, Date?) {
        if let power,
           let liveSoc = MobileLivePowerResponse.validatedStateOfCharge(
               power.stateOfCharge,
               takenAt: power.sources.stateOfChargeAt,
               now: now
           ) {
            return (liveSoc, power.sources.stateOfChargeAt)
        }
        if let summary, let fallbackSoc = summary.batteryStateOfCharge(at: now) {
            return (fallbackSoc, summary.latestBatterySocAt)
        }
        return (nil, nil)
    }

    private static func filterForecast(
        _ intervals: [SolarForecastInterval]?,
        for now: Date,
        in timeZone: TimeZone?
    ) -> [SolarForecastInterval]? {
        guard let intervals, !intervals.isEmpty, let timeZone else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        guard let day = calendar.dateInterval(of: .day, for: now) else { return nil }
        let overlapping = intervals.filter { $0.periodStart < day.end && $0.periodEnd > day.start }
        return overlapping.isEmpty ? nil : overlapping
    }
}
