import CryptoKit
import Foundation
import PWUsageCore
import WidgetKit

/// A disposable launch snapshot, never evidence of a valid authenticated session.
@MainActor
final class DashboardCache {
    struct Reading<Response: Codable>: Codable {
        let response: Response
        let savedAt: Date
    }

    struct Snapshot: Codable {
        var sites: [MobileSite] = []
        var live: [String: Reading<MobileLiveResponse>] = [:]
        var bill: [String: Reading<MobileBillResponse>] = [:]
        var serverBillSiteIDs: Set<String>?
    }

    private(set) var snapshot: Snapshot
    private let fileURL: URL
    private let widgetStore: TodayEnergySnapshotStore?
    private var widgetSiteID: String?
    /// Today's flow day and forecast for the widget sparklines. Memory only, never in the app cache file.
    private var flowDay: EnergyFlowDay?
    /// The site `flowDay` and `solarForecast` were loaded for.
    private var flowSiteID: String?
    private var solarForecast: [SolarForecastInterval] = []
    private(set) var lastPublishedAt: Date?
    private let now: () -> Date
    private let reloadTimelines: (String) -> Void

    init(fileURL: URL, widgetStore: TodayEnergySnapshotStore? = nil,
         now: @escaping () -> Date = Date.init,
         reloadTimelines: @escaping (String) -> Void = { WidgetCenter.shared.reloadTimelines(ofKind: $0) }) {
        self.now = now
        self.reloadTimelines = reloadTimelines
        self.widgetStore = widgetStore
        self.fileURL = fileURL
        snapshot = (try? Data(contentsOf: fileURL))
            .flatMap { try? JSONDecoder().decode(Snapshot.self, from: $0) } ?? Snapshot()
        let serverBillIDs = snapshot.serverBillSiteIDs ?? []
        snapshot.bill = snapshot.bill.filter { serverBillIDs.contains($0.key) || $0.value.response.revision != nil }
    }

    static func persistent(apiOrigin: URL) -> DashboardCache {
        let key = SHA256.hash(data: Data(apiOrigin.absoluteString.utf8))
            .map { String(format: "%02x", $0) }.joined()
        let directory = URL.cachesDirectory.appendingPathComponent("pwusage", isDirectory: true)
        return DashboardCache(
            fileURL: directory.appendingPathComponent("dashboard-\(key).json"), widgetStore: .shared())
    }

    func storeSites(_ sites: [MobileSite]) {
        snapshot.sites = sites
        let authorizedIDs = Set(sites.map(\.id))
        snapshot.live = snapshot.live.filter { authorizedIDs.contains($0.key) }
        snapshot.bill = snapshot.bill.filter { authorizedIDs.contains($0.key) }
        snapshot.serverBillSiteIDs?.formIntersection(authorizedIDs)
        let selectedSiteWasRevoked = widgetSiteID.map { !authorizedIDs.contains($0) } ?? false
        // The App Group file can outlive an evicted private cache and its in-memory selection.
        if sites.isEmpty || selectedSiteWasRevoked { selectWidgetSite(nil) }
        persist()
    }

    func selectWidgetSite(_ siteID: String?) {
        widgetSiteID = siteID
        publishWidget()
    }

    private func publishWidget() {
        guard let widgetStore else { return }
        let previous = widgetStore.load()
        var removedSnapshot = false
        if let siteID = widgetSiteID, let reading = snapshot.live[siteID] {
            let response = reading.response
            let site = response.site
            let energy = TodayEnergy(localDate: site.localDate, homeKwh: response.today.homeKwh,
                                     solarKwh: response.today.solarKwh, gridNetKwh: response.today.gridNetKwh,
                                     batteryNetKwh: response.today.batteryNetKwh, activeTariff: response.activeTariff,
                                     todayComplete: response.todayComplete,
                                     energyDataThrough: response.sources.energyDataThrough)
            let value = TodayEnergySnapshot(siteID: siteID, siteName: site.name, timezone: site.timezone,
                                            fetchedAt: reading.savedAt, energy: energy,
                                            todayCost: response.todayCost,
                                            batteryStateOfCharge: response.stateOfCharge,
                                            batteryStateOfChargeAt: response.sources.stateOfChargeAt,
                                            flowDay: widgetFlowDay(localDate: site.localDate),
                                            solarForecast: widgetForecast(localDate: site.localDate,
                                                                          timezone: site.timezone))
            guard value != previous else { return }
            do { try widgetStore.save(value) } catch {
                // A failed save must not also cost the totals: retry once without the sparkline data.
                var totalsOnly = value
                totalsOnly.flowDay = nil
                totalsOnly.solarForecast = nil
                if (try? widgetStore.save(totalsOnly)) == nil {
                    widgetStore.clear()
                    removedSnapshot = true
                }
            }
        } else {
            guard previous != nil else { return }
            widgetStore.clear()
            removedSnapshot = true
        }
        let date = now()
        // Removal invalidates already-rendered account/site data immediately.
        // Only routine snapshot updates consume the throttled refresh budget.
        let reloadIsDue = lastPublishedAt.map { date.timeIntervalSince($0) >= 15 * 60 } ?? true
        guard removedSnapshot || reloadIsDue else { return }
        // The first replacement must invalidate the empty timeline immediately.
        lastPublishedAt = removedSnapshot ? nil : date
        reloadTimelines(TodayEnergySnapshot.widgetKind)
        reloadTimelines(TodayEnergySnapshot.metricWidgetKind)
    }

    func storeLive(_ response: MobileLiveResponse, at date: Date) {
        guard snapshot.sites.contains(where: { $0.id == response.site.id }) else { return }
        snapshot.live[response.site.id] = Reading(response: response, savedAt: date)
        if response.site.id == widgetSiteID { publishWidget() }
        persist()
    }

    /// Remembers today's flow day and solar forecast for `siteID` and publishes them to the widget sparklines. Nothing
    /// is published until the widget selection is that site, so an unverified launch cannot touch the widget file.
    func storeTodayFlow(_ day: EnergyFlowDay?, forecast: [SolarForecastInterval], siteID: String) {
        flowDay = day
        solarForecast = forecast
        flowSiteID = siteID
        guard widgetSiteID == siteID else { return }
        publishWidget()
    }

    /// The flow day only when it belongs to the selected site's current local day.
    private func widgetFlowDay(localDate: String) -> EnergyFlowDay? {
        guard flowSiteID == widgetSiteID, let flowDay, flowDay.day == localDate else { return nil }
        return flowDay
    }

    /// Forecast intervals overlapping the site's local day, `nil` when none do.
    private func widgetForecast(localDate: String, timezone: String) -> [SolarForecastInterval]? {
        guard flowSiteID == widgetSiteID,
              let day = Self.dayInterval(localDate: localDate, timezone: timezone) else { return nil }
        let overlapping = solarForecast.filter { $0.periodStart < day.end && $0.periodEnd > day.start }
        return overlapping.isEmpty ? nil : overlapping
    }

    /// `[start, next midnight)` of the site's local day in its time zone.
    private static func dayInterval(localDate: String, timezone: String) -> DateInterval? {
        guard let zone = TimeZone(identifier: timezone) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let parts = localDate.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        let components = DateComponents(calendar: calendar, timeZone: zone,
                                        year: parts[0], month: parts[1], day: parts[2])
        guard let start = calendar.date(from: components) else { return nil }
        return calendar.dateInterval(of: .day, for: start)
    }

    func storeBill(_ response: MobileBillResponse, at date: Date) {
        guard snapshot.sites.contains(where: { $0.id == response.site.id }) else { return }
        snapshot.serverBillSiteIDs = (snapshot.serverBillSiteIDs ?? []).union([response.site.id])
        snapshot.bill[response.site.id] = Reading(response: response, savedAt: date)
        persist()
    }

    func clear() {
        snapshot = Snapshot()
        flowDay = nil
        solarForecast = []
        flowSiteID = nil
        selectWidgetSite(nil)
        try? FileManager.default.removeItem(at: fileURL)
    }

    private func persist() {
        // A cache failure must never turn a successful network refresh into an error.
        do {
            try FileManager.default.createDirectory(
                at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(snapshot)
            try data.write(to: fileURL, options: [.atomic, .completeFileProtectionUnlessOpen])
        } catch { /* iOS may evict or temporarily make the cache unavailable. */ }
    }
}
