import Foundation
import PWUsageCore

/// What loading a site's older history needs from the app: the server fill, the on-device history,
/// the site's time zone, and the server's solar setup for where to start.
@MainActor
protocol SiteDeepHistoryEnvironment: AnyObject {
    func fill(siteID: String, from: String, days: Int) async throws -> MobileSolarHistoryFillResponse
    /// Keep a fill's returned days in the on-device solar history.
    func storeDays(_ fill: MobileSolarHistoryFill, scope: SolarForecastSiteScope) async throws
    /// The site's time zone, nil while history is unavailable.
    func siteTimeZone(scope: SolarForecastSiteScope) async -> TimeZone?
    /// The server's solar setup for the site, nil when it cannot be read.
    func serverSystem(scope: SolarForecastSiteScope) async -> ServerSolarSystem?
}

/// The app's environment: the fill route, the shared history store and its sync, and the server's
/// solar setup.
@MainActor
final class LiveSiteDeepHistoryEnvironment: SiteDeepHistoryEnvironment {
    private let api: any MobileSolarHistoryFillAPI
    private let historySync: SolarHistorySync
    private let setup: ServerSolarLayoutRecords

    init(api: any MobileSolarHistoryFillAPI, historySync: SolarHistorySync, setup: ServerSolarLayoutRecords) {
        self.api = api
        self.historySync = historySync
        self.setup = setup
    }

    func fill(siteID: String, from: String, days: Int) async throws -> MobileSolarHistoryFillResponse {
        try await api.fillSolarHistory(siteID: siteID, from: from, days: days)
    }

    func storeDays(_ fill: MobileSolarHistoryFill, scope: SolarForecastSiteScope) async throws {
        try await historySync.history.merge(fill, scope: scope)
    }

    /// The stored zone, or one learned by the ordinary history sync.
    func siteTimeZone(scope: SolarForecastSiteScope) async -> TimeZone? {
        if let zone = try? await historySync.history.timeZone(scope: scope) { return zone }
        guard case .synced(let zone) = await historySync.sync(scope: scope) else { return nil }
        return zone
    }

    /// The cached body when it is under five minutes old, otherwise a fresh read; the cached body
    /// when the server cannot be reached.
    func serverSystem(scope: SolarForecastSiteScope) async -> ServerSolarSystem? {
        if let fresh = try? await setup.refresh(scope: scope, maxAge: 300) { return fresh }
        return await setup.system(scope: scope)
    }
}
