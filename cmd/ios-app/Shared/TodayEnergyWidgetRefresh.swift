import Foundation
import PWUsageCore

/// Fetches within WidgetKit's timeline invocation, independently of the app lifecycle.
struct TodayEnergyWidgetRefresh: Sendable {
    let origin: URL
    let session: URLSession
    let store: TodayEnergySnapshotStore
    var appVersion: String? = SharedWebSession.appVersionHeaderValue()

    private struct CachedRefresh: Codable {
        let origin: URL
        let selection: TodayEnergySnapshot
        // nil records rejected authorization, preventing offline fallback to revoked data.
        let snapshot: TodayEnergySnapshot?
        /// The last `/days` top-up request, so a lagging day is not asked for on every refresh. Optional for old files.
        var daysAttempt: DaysAttempt?
    }

    private struct DaysAttempt: Codable {
        let attemptedAt: Date
        let localDate: String
    }

    /// A lagging open day is re-requested at most this often.
    private static let daysBackoff: TimeInterval = 15 * 60

    private var cacheURL: URL {
        store.refreshFileURL
    }

    static func current() async -> TodayEnergySnapshot? {
        await TodayEnergyWidgetRefreshCoordinator.shared.current()
    }

    static func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.default
        configuration.httpCookieStorage = SharedWebSession.cookieStorage()
        configuration.httpShouldSetCookies = true
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 8
        configuration.timeoutIntervalForResource = 12
        return URLSession(configuration: configuration)
    }

    func load(at date: Date? = nil) async -> TodayEnergySnapshot? {
        let now = date ?? Date()
        guard let selection = store.load() else { return nil }
        let matchingCache = cachedRefresh(for: selection)
        let fallback = matchingCache.map(\.snapshot) ?? selection
        // Several widget kinds can request the same site around the same time.
        if let cached = matchingCache?.snapshot, let fresh = currentSnapshot(cached, at: now) { return fresh }
        if matchingCache == nil, let fresh = currentSnapshot(selection, at: now) { return fresh }

        return await fetch(selection: selection, fallback: fallback, at: date)
    }

    private func cachedRefresh(for selection: TodayEnergySnapshot) -> CachedRefresh? {
        let cached = (try? Data(contentsOf: cacheURL))
            .flatMap { try? JSONDecoder().decode(CachedRefresh.self, from: $0) }
        return cached.flatMap { $0.origin == origin && $0.selection == selection ? $0 : nil }
    }

    private func currentSnapshot(_ snapshot: TodayEnergySnapshot, at now: Date) -> TodayEnergySnapshot? {
        let age = now.timeIntervalSince(snapshot.fetchedAt)
        guard age >= 0, age < 5 * 60, snapshot.availability(at: now) == .current else { return nil }
        return snapshot
    }

    private enum LiveOutcome {
        /// A snapshot built from `/live`, not yet topped up or saved.
        case fresh(TodayEnergySnapshot)
        /// Nothing new to save: a fallback, a revoked session or a changed selection.
        case settled(TodayEnergySnapshot?)
    }

    private func fetch(
        selection: TodayEnergySnapshot, fallback: TodayEnergySnapshot?, at date: Date?
    ) async -> TodayEnergySnapshot? {
        do {
            guard let url = requestURL(for: selection, suffix: "live",
                                       query: [URLQueryItem(name: "view", value: "mobile")]) else { return fallback }
            let (data, response) = try await session.data(for: makeRequest(url))
            let outcome = try interpret(data: data, response: response, selection: selection,
                                        fallback: fallback, at: date)
            switch outcome {
            case let .settled(value):
                return value
            case let .fresh(live):
                let (value, attempt) = await topUpFlowDay(live, selection: selection, at: date ?? Date())
                let current = store.load()
                guard current == selection else { return current }
                save(value, selection: selection, daysAttempt: attempt)
                return value
            }
        } catch {
            let current = store.load()
            return current == selection ? fallback : current
        }
    }

    private func makeRequest(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        if let appVersion, !appVersion.isEmpty {
            request.setValue(appVersion, forHTTPHeaderField: SharedWebSession.appVersionHeaderField)
        }
        return request
    }

    private func requestURL(for selection: TodayEnergySnapshot, suffix: String, query: [URLQueryItem]) -> URL? {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/%?#"))
        guard !selection.siteID.isEmpty,
              let encodedID = selection.siteID.addingPercentEncoding(withAllowedCharacters: allowed),
              var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            return nil
        }
        components.percentEncodedPath = "/api/site/\(encodedID)/\(suffix)"
        components.queryItems = query
        return components.url
    }

    /// Fetches today's day record when the carried flow day stops short of the live reading. Every failure keeps
    /// the carried day: only `/live` decides whether the snapshot is revoked.
    private func topUpFlowDay(
        _ snapshot: TodayEnergySnapshot, selection: TodayEnergySnapshot, at now: Date
    ) async -> (TodayEnergySnapshot, DaysAttempt?) {
        let localDate = snapshot.energy.localDate
        let previous = lastDaysAttempt(for: selection, localDate: localDate)
        guard snapshot.flowDayIsBehind else { return (snapshot, previous) }
        if let previous, now.timeIntervalSince(previous.attemptedAt) < Self.daysBackoff, previous.attemptedAt <= now {
            return (snapshot, previous)
        }
        let attempt = DaysAttempt(attemptedAt: now, localDate: localDate)
        guard let url = requestURL(for: selection, suffix: "days",
                                   query: [URLQueryItem(name: "from", value: snapshot.energy.localDate)]),
            let (data, response) = try? await session.data(for: makeRequest(url)),
            let http = response as? HTTPURLResponse, (200 ..< 300).contains(http.statusCode),
            let days = try? MobileContractDecoder.make().decode(SiteDaysResponse.self, from: data),
            let record = days.days.first(where: { $0.day == snapshot.energy.localDate }),
            let day = EnergyFlowDay(record: record), let end = day.lastReadingEnd,
            end > (snapshot.flowDay?.lastReadingEnd ?? .distantPast) else { return (snapshot, attempt) }
        var topped = snapshot
        topped.flowDay = day
        return (topped, attempt)
    }

    /// The last `/days` attempt for this site and day, even when the app has since replaced the selection.
    private func lastDaysAttempt(for selection: TodayEnergySnapshot, localDate: String) -> DaysAttempt? {
        guard let attempt = siteCache(for: selection)?.daysAttempt, attempt.localDate == localDate else { return nil }
        return attempt
    }

    /// The widget's last saved flow day for this site and day, even when the app has since replaced the selection,
    /// so a topped-up curve survives an app rewrite from older local history.
    private func cachedFlowDay(for selection: TodayEnergySnapshot, localDate: String) -> EnergyFlowDay? {
        guard let day = siteCache(for: selection)?.snapshot?.flowDay, day.day == localDate else { return nil }
        return day
    }

    /// The widget cache for the selection's origin and site, whatever selection it was saved against.
    private func siteCache(for selection: TodayEnergySnapshot) -> CachedRefresh? {
        let cached = (try? Data(contentsOf: cacheURL))
            .flatMap { try? JSONDecoder().decode(CachedRefresh.self, from: $0) }
        guard let cached, cached.origin == origin, cached.selection.siteID == selection.siteID else { return nil }
        return cached
    }

    private func interpret(
        data: Data,
        response: URLResponse,
        selection: TodayEnergySnapshot,
        fallback: TodayEnergySnapshot?,
        at date: Date?
    ) throws -> LiveOutcome {
        // Sign-out or a different app selection invalidates any in-flight widget result.
        guard store.load() == selection else { return .settled(store.load()) }
        guard let http = response as? HTTPURLResponse else { return .settled(fallback) }
        if http.statusCode == 401 || http.statusCode == 403 {
            save(nil, selection: selection)
            return .settled(nil)
        }
        guard (200 ..< 300).contains(http.statusCode) else { return .settled(fallback) }
        // Validate against receipt time: the server may have refreshed SOC during the request.
        let receivedAt = date ?? Date()
        let live = try MobileContractDecoder.make(now: { receivedAt }).decode(MobileLiveResponse.self, from: data)
        guard live.site.id == selection.siteID else { return .settled(fallback) }
        let value = TodayEnergySnapshot(
            siteID: live.site.id, siteName: live.site.name, timezone: live.site.timezone, fetchedAt: receivedAt,
            energy: TodayEnergy(localDate: live.site.localDate, homeKwh: live.today.homeKwh,
                                solarKwh: live.today.solarKwh, gridNetKwh: live.today.gridNetKwh,
                                batteryNetKwh: live.today.batteryNetKwh, activeTariff: live.activeTariff,
                                todayComplete: live.todayComplete,
                                energyDataThrough: live.sources.energyDataThrough),
            todayCost: live.todayCost, batteryStateOfCharge: live.stateOfCharge,
            batteryStateOfChargeAt: live.sources.stateOfChargeAt,
            flowDay: laterFlowDay(laterFlowDay(fallback?.flowDay, selection.flowDay),
                                  cachedFlowDay(for: selection, localDate: live.site.localDate)),
            solarForecast: selection.solarForecast)
        guard value.availability(at: receivedAt) != .missing else { return .settled(fallback) }
        return .fresh(value)
    }

    /// The day with the later last reading, so the widget never regresses behind the app's copy.
    private func laterFlowDay(_ first: EnergyFlowDay?, _ second: EnergyFlowDay?) -> EnergyFlowDay? {
        guard let first else { return second }
        guard let second else { return first }
        return (second.lastReadingEnd ?? .distantPast) > (first.lastReadingEnd ?? .distantPast) ? second : first
    }

    private func save(
        _ snapshot: TodayEnergySnapshot?, selection: TodayEnergySnapshot, daysAttempt: DaysAttempt? = nil
    ) {
        // Never write the app's selection file: a late widget write must not undo logout.
        let value = CachedRefresh(origin: origin, selection: selection, snapshot: snapshot, daysAttempt: daysAttempt)
        try? JSONEncoder().encode(value).write(
            to: cacheURL,
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
    }
}

// Widget kinds share the extension process. Actor reentrancy must not start a second fetch.
private actor TodayEnergyWidgetRefreshCoordinator {
    static let shared = TodayEnergyWidgetRefreshCoordinator()
    private var pending: Task<TodayEnergySnapshot?, Never>?

    func current() async -> TodayEnergySnapshot? {
        if let pending { return await pending.value }
        let task = Task { await Self.fetchCurrent() }
        pending = task
        let value = await task.value
        pending = nil
        return value
    }

    /// Kept here so every refresh goes through this single in-flight task.
    private static func fetchCurrent() async -> TodayEnergySnapshot? {
        guard let store = TodayEnergySnapshotStore.shared(),
              let configuration = try? AppConfiguration.fromBundle() else { return nil }
        let session = TodayEnergyWidgetRefresh.makeSession()
        defer { session.finishTasksAndInvalidate() }
        return await TodayEnergyWidgetRefresh(
            origin: configuration.apiOrigin, session: session, store: store
        ).load()
    }
}
