import Foundation
import PWUsageCore

/// Local projections derived from `SiteStore` / `DashboardCoordinator` primitives via `PWUsageCore`.
extension DashboardCoordinator {
    /// The site's time zone when loaded from any primitive or `SiteStore` metadata, or `nil` when unknown.
    var knownSiteTimeZone: TimeZone? {
        if let todayZone = today.response?.timeZone { return todayZone }
        let identifier = bill.response?.site.timezone
            ?? activeTariffTimeline?.timezone
            ?? siteStore?.metadata(siteID: selectedSiteID)?.timezone
        return identifier.flatMap(TimeZone.init(identifier:))
    }

    var siteTimeZoneIdentifier: String {
        knownSiteTimeZone?.identifier ?? "UTC"
    }

    var siteTimeZone: TimeZone? {
        knownSiteTimeZone ?? .gmt
    }

    var siteCurrency: String {
        bill.response?.currentBill.currency
            ?? activeTariffTimeline?.currency
            ?? siteStore?.metadata(siteID: selectedSiteID)?.currency
            ?? "USD"
    }

    var activeTariffTimeline: SiteTariffsTimelineResponse? {
        tariffs.response ?? savingsTimeline
    }

    var todaySummary: TodayEnergySummary? {
        today.response?.day.map(TodayEnergySummary.init(day:))
    }

    var todayEnergyDataThrough: Date? {
        todaySummary?.energyDataThrough
    }

    var todayHistoryRefreshStatus: MobileLiveResponse.HistoryRefreshStatus? {
        today.isRestored ? nil : today.response?.status
    }

    func todayCost() -> TodayEnergyCost? {
        guard let day = today.response?.day,
              let timeline = activeTariffTimeline,
              let zone = siteTimeZone else {
            return nil
        }
        return TodayCostCalculator.cost(
            day: day,
            timeline: timeline,
            currency: siteCurrency,
            timeZone: zone
        )
    }

    func loadTimingProjection(at date: Date) -> ActiveLoadTimingProjection.Result {
        if let timeline = activeTariffTimeline {
            return ActiveLoadTimingProjection.evaluate(
                from: timeline,
                bill: bill.response,
                today: today.response?.day,
                billingDay: billingDay,
                at: date
            )
        }
        guard let loadTiming = bill.response?.loadTiming else {
            return ActiveLoadTimingProjection.Result(activeTariff: nil, activeLoadTiming: nil)
        }
        return fallbackLoadTimingProjection(from: loadTiming)
    }

    private func fallbackLoadTimingProjection(from loadTiming: LoadTiming) -> ActiveLoadTimingProjection.Result {
        guard loadTiming.hasTariff else {
            return ActiveLoadTimingProjection.Result(activeTariff: nil, activeLoadTiming: nil)
        }
        let activePeriod = loadTiming.periods.first(where: \.isActive)
            ?? loadTiming.pricingPeriods.first(where: \.isActive)
        let activeTiming = activePeriod.map { period in
            ActiveLoadTiming(
                periodName: period.name,
                buyRate: period.buyRate,
                sellRate: period.sellRate,
                marginalCost: period.marginalCost,
                basis: period.basis,
                balanceKwh: period.basis == "unobserved" ? nil : period.cycleNetExportKwh,
                energyDataThrough: bill.response?.sources.energyDataThrough
            )
        }
        let label = bill.response?.currentBill.periods.first?.tariffName ?? "Tariff"
        return ActiveLoadTimingProjection.Result(activeTariff: label, activeLoadTiming: activeTiming)
    }
}
