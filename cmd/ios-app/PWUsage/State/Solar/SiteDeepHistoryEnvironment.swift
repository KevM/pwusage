import Foundation
import PWUsageCore

/// What loading a site's older history needs from the app: the server fill, the on-device history,
/// the site's time zone, and the server's solar setup for where to start.
@MainActor
protocol SiteDeepHistoryEnvironment: AnyObject {
    func fill(siteID: String, from: String, days: Int) async throws -> SiteDaysFill
    /// Keep a fill's returned days in the on-device solar history.
    func storeDays(_ fill: SiteDaysFill, scope: SolarForecastSiteScope) async throws
    /// The site's time zone, nil while history is unavailable.
    func siteTimeZone(scope: SolarForecastSiteScope) async -> TimeZone?
    /// The server's solar setup for the site, nil when it cannot be read.
    func serverSystem(scope: SolarForecastSiteScope) async -> ServerSolarSystem?
    /// Merge the server's settled-year files into the on-device history and say what they hold;
    /// `.none` when they cannot be read, so the walk fills as before.
    func yearFileCoverage(scope: SolarForecastSiteScope) async -> SiteDayYearCoverage
}

/// The app's environment: the fill route, settled-year files, the shared history store and its sync,
/// and the server's solar setup.
@MainActor
final class LiveSiteDeepHistoryEnvironment: SiteDeepHistoryEnvironment {
    private let api: any SiteDaysFillAPI
    private let historySync: SolarHistorySync
    private let setup: ServerSolarLayoutRecords
    private let yearFiles: SiteDayYearFileLoader?

    init(
        api: any SiteDaysFillAPI, historySync: SolarHistorySync, setup: ServerSolarLayoutRecords,
        yearFiles: SiteDayYearFileLoader? = nil
    ) {
        self.api = api
        self.historySync = historySync
        self.setup = setup
        self.yearFiles = yearFiles
    }

    func yearFileCoverage(scope: SolarForecastSiteScope) async -> SiteDayYearCoverage {
        guard let yearFiles else { return .none }
        do { return try await yearFiles.load(scope: scope) } catch { return .none }
    }

    func fill(siteID: String, from: String, days: Int) async throws -> SiteDaysFill {
        try await api.fillSiteDays(siteID: siteID, from: from, days: days)
    }

    func storeDays(_ fill: SiteDaysFill, scope: SolarForecastSiteScope) async throws {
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
