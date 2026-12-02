import CryptoKit
import Foundation
import PWUsageCore
import WidgetKit

/// App Group file persistence for `SiteStoreSnapshot`, shared by the iOS app and widgets.
struct SiteStoreFile: Sendable {
    let fileURL: URL

    static func persistent(apiOrigin: URL, fileManager: FileManager = .default) -> SiteStoreFile {
        let key = SHA256.hash(data: Data(apiOrigin.absoluteString.utf8))
            .map { String(format: "%02x", $0) }
            .joined()
        let directory: URL = if let group = Bundle.main.object(forInfoDictionaryKey: "PWUSAGE_APP_GROUP") as? String,
                                let container = fileManager.containerURL(
                                    forSecurityApplicationGroupIdentifier: group
                                ) {
            container
        } else {
            URL.cachesDirectory.appendingPathComponent("pwusage", isDirectory: true)
        }
        return SiteStoreFile(fileURL: directory.appendingPathComponent("site-store-\(key).json"))
    }

    func load() -> SiteStoreSnapshot? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return try? JSONDecoder().decode(SiteStoreSnapshot.self, from: data)
    }

    func save(_ snapshot: SiteStoreSnapshot) throws {
        let directory = fileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(snapshot)
        try data.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func clear() {
        // Write a tombstone atomically before removal, so a failed removal cannot expose old data.
        try? Data("{}".utf8).write(
            to: fileURL,
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
        try? FileManager.default.removeItem(at: fileURL)
    }
}

/// Persisted App Group store of per-site primitives (`metadata`, `today`, `power`, `bill`, `tariffs`).
/// Drives instant app launch, widget snapshot projection, and sign-out cleanup.
@MainActor
final class SiteStore {
    private(set) var snapshot: SiteStoreSnapshot
    private let file: SiteStoreFile
    private let widgetStore: TodayEnergySnapshotStore?
    private var widgetSiteID: String?
    private var solarForecastBySite: [String: [SolarForecastInterval]] = [:]
    private(set) var lastPublishedAt: Date?
    private let now: () -> Date
    private let reloadTimelines: (String) -> Void

    init(
        fileURL: URL,
        widgetStore: TodayEnergySnapshotStore? = nil,
        now: @escaping () -> Date = Date.init,
        reloadTimelines: @escaping (String) -> Void = { WidgetCenter.shared.reloadTimelines(ofKind: $0) }
    ) {
        file = SiteStoreFile(fileURL: fileURL)
        self.widgetStore = widgetStore
        self.now = now
        self.reloadTimelines = reloadTimelines
        var loaded = file.load() ?? SiteStoreSnapshot()
        let serverBillIDs = loaded.serverBillSiteIDs ?? []
        for siteID in loaded.entries.keys {
            if let bill = loaded.entries[siteID]?.bill,
               !serverBillIDs.contains(siteID), bill.response.revision == nil {
                loaded.entries[siteID]?.bill = nil
            }
        }
        snapshot = loaded
    }

    static func persistent(apiOrigin: URL, fileManager: FileManager = .default) -> SiteStore {
        SiteStore(
            fileURL: SiteStoreFile.persistent(apiOrigin: apiOrigin, fileManager: fileManager).fileURL,
            widgetStore: .shared()
        )
    }

    func metadata(siteID: String) -> SiteStoreSnapshot.Metadata? {
        snapshot.entries[siteID]?.metadata
    }

    func today(siteID: String) -> SiteStoreSnapshot.TodayRecord? {
        snapshot.entries[siteID]?.today
    }

    func power(siteID: String) -> SiteStoreSnapshot.Reading<MobileLivePowerResponse>? {
        snapshot.entries[siteID]?.power
    }

    func bill(siteID: String) -> SiteStoreSnapshot.Reading<MobileBillResponse>? {
        snapshot.entries[siteID]?.bill
    }

    func tariffs(siteID: String) -> SiteStoreSnapshot.TariffsRecord? {
        snapshot.entries[siteID]?.tariffs
    }

    func storeSites(_ sites: [MobileSite]) {
        snapshot.sites = sites
        let authorizedIDs = Set(sites.map(\.id))
        snapshot.entries = snapshot.entries.filter { authorizedIDs.contains($0.key) }
        snapshot.serverBillSiteIDs?.formIntersection(authorizedIDs)
        solarForecastBySite = solarForecastBySite.filter { authorizedIDs.contains($0.key) }
        for site in sites {
            var entry = snapshot.entries[site.id] ?? SiteStoreSnapshot.Entry()
            var meta = entry.metadata ?? SiteStoreSnapshot.Metadata(id: site.id, name: site.name)
            meta.id = site.id
            meta.name = site.name
            meta.billingDay = site.billingDay
            entry.metadata = meta
            snapshot.entries[site.id] = entry
        }
        let selectedSiteWasRevoked = widgetSiteID.map { !authorizedIDs.contains($0) } ?? false
        if sites.isEmpty || selectedSiteWasRevoked {
            selectWidgetSite(nil)
        }
        persist()
    }

    func selectWidgetSite(_ siteID: String?) {
        widgetSiteID = siteID
        if snapshot.selectedSiteID != siteID {
            snapshot.selectedSiteID = siteID
            persist()
        }
        publishWidget()
    }

    func storeToday(_ today: SiteStoreSnapshot.TodayRecord, for siteID: String) {
        guard isAuthorizedSite(siteID) else { return }
        var entry = snapshot.entries[siteID] ?? SiteStoreSnapshot.Entry()
        entry.today = today
        var meta = entry.metadata ?? defaultMetadata(siteID: siteID)
        meta.timezone = today.timeZoneIdentifier
        entry.metadata = meta
        snapshot.entries[siteID] = entry
        if siteID == widgetSiteID { publishWidget() }
        persist()
    }

    func storePower(_ response: MobileLivePowerResponse, at date: Date, persistToDisk: Bool = true) {
        guard isAuthorizedSite(response.siteID) else { return }
        var entry = snapshot.entries[response.siteID] ?? SiteStoreSnapshot.Entry()
        entry.power = SiteStoreSnapshot.Reading(response: response, savedAt: date)
        snapshot.entries[response.siteID] = entry
        if response.siteID == widgetSiteID { publishWidget() }
        if persistToDisk { persist() }
    }

    func storeBill(_ response: MobileBillResponse, at date: Date) {
        let siteID = response.site.id
        guard isAuthorizedSite(siteID) else { return }
        snapshot.serverBillSiteIDs = (snapshot.serverBillSiteIDs ?? []).union([siteID])
        var entry = snapshot.entries[siteID] ?? SiteStoreSnapshot.Entry()
        entry.bill = SiteStoreSnapshot.Reading(response: response, savedAt: date)
        var meta = entry.metadata ?? defaultMetadata(siteID: siteID)
        meta.name = response.site.name
        meta.timezone = response.site.timezone
        meta.currency = response.currentBill.currency
        entry.metadata = meta
        snapshot.entries[siteID] = entry
        if siteID == widgetSiteID { publishWidget() }
        persist()
    }

    func storeTariffs(
        _ timeline: SiteTariffsTimelineResponse,
        etag: String?,
        for siteID: String,
        at date: Date
    ) {
        guard isAuthorizedSite(siteID) else { return }
        var entry = snapshot.entries[siteID] ?? SiteStoreSnapshot.Entry()
        entry.tariffs = SiteStoreSnapshot.TariffsRecord(timeline: timeline, etag: etag, savedAt: date)
        var meta = entry.metadata ?? defaultMetadata(siteID: siteID)
        meta.timezone = timeline.timezone
        meta.currency = timeline.currency
        entry.metadata = meta
        snapshot.entries[siteID] = entry
        if siteID == widgetSiteID { publishWidget() }
        persist()
    }

    func touchTariffs(for siteID: String, at date: Date) {
        guard isAuthorizedSite(siteID), var entry = snapshot.entries[siteID], var tariffs = entry.tariffs else {
            return
        }
        tariffs.savedAt = date
        entry.tariffs = tariffs
        snapshot.entries[siteID] = entry
        persist()
    }

    func storeSolarForecast(_ intervals: [SolarForecastInterval], for siteID: String) {
        guard isAuthorizedSite(siteID) else { return }
        solarForecastBySite[siteID] = intervals
        guard widgetSiteID == siteID else { return }
        publishWidget()
    }

    func persistSnapshot() {
        persist()
    }

    func clear() {
        snapshot = SiteStoreSnapshot()
        solarForecastBySite = [:]
        selectWidgetSite(nil)
        file.clear()
    }

    private func isAuthorizedSite(_ siteID: String) -> Bool {
        snapshot.sites.contains { $0.id == siteID }
    }

    private func defaultMetadata(siteID: String) -> SiteStoreSnapshot.Metadata {
        let site = snapshot.sites.first { $0.id == siteID }
        return SiteStoreSnapshot.Metadata(
            id: siteID,
            name: site?.name ?? siteID,
            timezone: "UTC",
            billingDay: site?.billingDay ?? 1,
            currency: "USD"
        )
    }

    private func publishWidget() {
        guard let widgetStore else { return }
        let previous = widgetStore.load()
        var removedSnapshot = false
        if let siteID = widgetSiteID, let value = makeWidgetSnapshot(siteID: siteID) {
            guard value != previous else { return }
            do {
                try widgetStore.save(value)
            } catch {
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
        let reloadIsDue = lastPublishedAt.map { date.timeIntervalSince($0) >= 15 * 60 } ?? true
        guard removedSnapshot || reloadIsDue else { return }
        lastPublishedAt = removedSnapshot ? nil : date
        reloadTimelines(TodayEnergySnapshot.widgetKind)
        reloadTimelines(TodayEnergySnapshot.metricWidgetKind)
    }

    private func makeWidgetSnapshot(siteID: String) -> TodayEnergySnapshot? {
        guard let entry = snapshot.entries[siteID], entry.today != nil else { return nil }
        let meta = entry.metadata ?? defaultMetadata(siteID: siteID)
        let siteMetadata = TodayEnergySnapshot.SiteMetadata(
            id: siteID,
            name: meta.name,
            timezone: meta.timezone,
            currency: meta.currency
        )
        let fetchedAt = entry.today?.savedAt ?? entry.power?.savedAt ?? now()
        return TodayEnergySnapshot.make(TodayEnergySnapshot.Inputs(
            site: siteMetadata,
            day: entry.today?.day,
            power: entry.power?.response,
            timeline: entry.tariffs?.timeline,
            solarForecast: solarForecastBySite[siteID],
            now: now(),
            fetchedAt: fetchedAt
        ))
    }

    private func persist() {
        do {
            try file.save(snapshot)
        } catch {
            // A cache failure must never turn a successful network refresh into an error.
        }
    }
}
