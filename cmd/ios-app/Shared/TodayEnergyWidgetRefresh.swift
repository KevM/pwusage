import Foundation
import PWUsageCore

/// Fetches within WidgetKit's timeline invocation, independently of the app lifecycle.
struct TodayEnergyWidgetRefresh: Sendable {
    let origin: URL
    let session: URLSession
    let store: TodayEnergySnapshotStore
    var siteStoreFile: SiteStoreFile?
    var appVersion: String? = SharedWebSession.appVersionHeaderValue()

    private struct CachedRefresh: Codable {
        let origin: URL
        let selection: TodayEnergySnapshot
        // nil records rejected authorization, preventing offline fallback to revoked data.
        let snapshot: TodayEnergySnapshot?
        /// Latest `SiteDayRecord` + ETag fetched by the widget so `unchanged: true` can reuse it.
        var today: CachedToday?
    }

    private struct CachedToday: Codable, Equatable {
        let localDate: String
        let day: SiteDayRecord?
        let etag: String?
        let savedAt: Date
    }

    private enum EndpointResult<Value: Sendable>: Sendable {
        case value(Value)
        case unauthorized
        case failed
    }

    private struct ResolvedRefresh: Sendable {
        let response: SiteTodayRefreshResponse
        let day: SiteDayRecord?
        let etag: String?
        let power: MobileLivePowerResponse?
    }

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

    private func fetch(
        selection: TodayEnergySnapshot,
        fallback: TodayEnergySnapshot?,
        at date: Date?
    ) async -> TodayEnergySnapshot? {
        let requestNow = date ?? Date()
        let initialEntry = siteStoreFile?.load()?.entries[selection.siteID]
        let initialTimezone = initialEntry?.today?.timeZoneIdentifier
            ?? initialEntry?.metadata?.timezone
            ?? selection.timezone
        let cachedToday = resolveCachedToday(
            siteToday: initialEntry?.today,
            selection: selection,
            timezone: initialTimezone,
            at: requestNow
        )
        let knownEtag = cachedToday?.day != nil ? cachedToday?.etag : nil

        async let todayTask = fetchToday(selection: selection, knownEtag: knownEtag, at: date)
        async let powerTask = fetchPower(selection: selection, at: date)
        let (todayResult, powerResult) = await (todayTask, powerTask)

        return await handleParallelResults(
            todayResult: todayResult,
            powerResult: powerResult,
            context: RefreshContext(
                selection: selection, initialEntry: initialEntry,
                cachedToday: cachedToday, fallback: fallback, date: date
            )
        )
    }

    private struct RefreshContext: Sendable {
        let selection: TodayEnergySnapshot
        let initialEntry: SiteStoreSnapshot.Entry?
        let cachedToday: CachedToday?
        let fallback: TodayEnergySnapshot?
        let date: Date?
    }

    private func handleParallelResults(
        todayResult: EndpointResult<SiteTodayRefreshResponse>,
        powerResult: EndpointResult<MobileLivePowerResponse>,
        context: RefreshContext
    ) async -> TodayEnergySnapshot? {
        let currentSelection = store.load()
        guard currentSelection == context.selection else { return currentSelection }
        if case .unauthorized = todayResult { save(nil, selection: context.selection); return nil }
        if case .unauthorized = powerResult { save(nil, selection: context.selection); return nil }
        guard case .value(let todayResponse) = todayResult else { return context.fallback }
        let powerResponse: MobileLivePowerResponse? = if case .value(let power) = powerResult { power } else { nil }

        switch await resolveRefresh(
            todayResponse: todayResponse, power: powerResponse,
            cachedToday: context.cachedToday, selection: context.selection, at: context.date
        ) {
        case .unauthorized:
            let latest = store.load()
            guard latest == context.selection else { return latest }
            save(nil, selection: context.selection)
            return nil
        case .failed:
            return context.fallback
        case .value(let resolved):
            return finalizeSnapshot(
                selection: context.selection, initialEntry: context.initialEntry,
                resolved: resolved, fallback: context.fallback, at: context.date
            )
        }
    }

    private func resolveRefresh(
        todayResponse: SiteTodayRefreshResponse,
        power: MobileLivePowerResponse?,
        cachedToday: CachedToday?,
        selection: TodayEnergySnapshot,
        at date: Date?
    ) async -> EndpointResult<ResolvedRefresh> {
        let receivedAt = date ?? Date()
        let responseLocalDate = TodayEnergySnapshot.localDate(receivedAt, timezone: todayResponse.timeZone.identifier)
        var effective = todayResponse
        var day: SiteDayRecord? = effective.unchanged
            ? (cachedToday?.day?.day == responseLocalDate ? cachedToday?.day : nil)
            : effective.day
        if effective.unchanged, day == nil, cachedToday?.day != nil, cachedToday?.etag != nil {
            switch await fetchToday(selection: selection, knownEtag: nil, at: date) {
            case .unauthorized: return .unauthorized
            case .value(let retried):
                effective = retried
                day = retried.day
            case .failed: break
            }
        }
        let etag = effective.unchanged ? (effective.etag ?? cachedToday?.etag) : effective.etag
        return .value(ResolvedRefresh(response: effective, day: day, etag: etag, power: power))
    }

    private func finalizeSnapshot(
        selection: TodayEnergySnapshot,
        initialEntry: SiteStoreSnapshot.Entry?,
        resolved: ResolvedRefresh,
        fallback: TodayEnergySnapshot?,
        at date: Date?
    ) -> TodayEnergySnapshot? {
        guard store.load() == selection else { return store.load() }
        let receivedAt = date ?? Date()
        let siteEntry = siteStoreFile?.load()?.entries[selection.siteID] ?? initialEntry
        let siteMetadata = TodayEnergySnapshot.SiteMetadata(
            id: selection.siteID,
            name: siteEntry?.metadata?.name ?? selection.siteName,
            timezone: resolved.response.timeZone.identifier,
            currency: siteEntry?.metadata?.currency
                ?? siteEntry?.tariffs?.timeline.currency
                ?? selection.todayCost?.currency
                ?? "USD"
        )
        let snapshot = TodayEnergySnapshot.make(TodayEnergySnapshot.Inputs(
            site: siteMetadata, day: resolved.day, power: resolved.power,
            timeline: siteEntry?.tariffs?.timeline,
            solarForecast: selection.solarForecast ?? fallback?.solarForecast,
            now: receivedAt, fetchedAt: receivedAt
        ))
        guard snapshot.availability(at: receivedAt) != .missing else { return fallback }
        guard store.load() == selection else { return store.load() }
        let localDate = TodayEnergySnapshot.localDate(receivedAt, timezone: resolved.response.timeZone.identifier)
        let cached = CachedToday(
            localDate: localDate,
            day: resolved.day,
            etag: resolved.etag,
            savedAt: receivedAt
        )
        save(snapshot, selection: selection, today: cached)
        return snapshot
    }

    private func fetchToday(
        selection: TodayEnergySnapshot,
        knownEtag: String?,
        at date: Date?
    ) async -> EndpointResult<SiteTodayRefreshResponse> {
        guard let url = requestURL(for: selection, suffix: "days/today/refresh", query: []) else {
            return .failed
        }
        do {
            var request = makeRequest(url)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(SiteTodayRefreshRequest.automatic(knownEtag: knownEtag))
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { return .failed }
            if http.statusCode == 401 || http.statusCode == 403 { return .unauthorized }
            guard (200 ..< 300).contains(http.statusCode) else { return .failed }
            let receivedAt = date ?? Date()
            let decoded = try MobileContractDecoder.make(now: { receivedAt })
                .decode(SiteTodayRefreshResponse.self, from: data)
            return .value(decoded)
        } catch {
            return .failed
        }
    }

    private func fetchPower(
        selection: TodayEnergySnapshot,
        at date: Date?
    ) async -> EndpointResult<MobileLivePowerResponse> {
        guard let url = requestURL(
            for: selection,
            suffix: "power",
            query: [URLQueryItem(name: "cached", value: "1")]
        ) else {
            return .failed
        }
        do {
            let (data, response) = try await session.data(for: makeRequest(url))
            guard let http = response as? HTTPURLResponse else { return .failed }
            if http.statusCode == 401 || http.statusCode == 403 { return .unauthorized }
            guard (200 ..< 300).contains(http.statusCode) else { return .failed }
            let receivedAt = date ?? Date()
            let decoded = try MobileContractDecoder.make(now: { receivedAt })
                .decode(MobileLivePowerResponse.self, from: data)
                .validating(siteID: selection.siteID)
            return .value(decoded)
        } catch {
            return .failed
        }
    }

    private func resolveCachedToday(
        siteToday: SiteStoreSnapshot.TodayRecord?,
        selection: TodayEnergySnapshot,
        timezone: String,
        at now: Date
    ) -> CachedToday? {
        let expectedLocalDate = TodayEnergySnapshot.localDate(now, timezone: timezone)
        let siteCandidate: CachedToday? = siteToday.flatMap { record in
            guard record.localDate == expectedLocalDate,
                  record.day == nil || record.day?.day == expectedLocalDate else { return nil }
            return CachedToday(
                localDate: record.localDate,
                day: record.day,
                etag: record.etag,
                savedAt: record.savedAt
            )
        }
        let widgetCandidate: CachedToday? = siteCache(for: selection).flatMap { cache in
            guard cache.snapshot != nil,
                  let today = cache.today,
                  today.localDate == expectedLocalDate,
                  today.day == nil || today.day?.day == expectedLocalDate else { return nil }
            return today
        }
        switch (siteCandidate, widgetCandidate) {
        case (nil, let candidate), (let candidate, nil):
            return candidate
        case (let left?, let right?):
            if (left.day != nil) != (right.day != nil) {
                return left.day != nil ? left : right
            }
            return right.savedAt > left.savedAt ? right : left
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
        components.queryItems = query.isEmpty ? nil : query
        return components.url
    }

    /// The widget cache for the selection's origin and site, whatever selection it was saved against.
    private func siteCache(for selection: TodayEnergySnapshot) -> CachedRefresh? {
        let cached = (try? Data(contentsOf: cacheURL))
            .flatMap { try? JSONDecoder().decode(CachedRefresh.self, from: $0) }
        guard let cached, cached.origin == origin, cached.selection.siteID == selection.siteID else { return nil }
        return cached
    }

    private func save(
        _ snapshot: TodayEnergySnapshot?,
        selection: TodayEnergySnapshot,
        today: CachedToday? = nil
    ) {
        // Never write the app's selection file: a late widget write must not undo logout.
        let value = CachedRefresh(origin: origin, selection: selection, snapshot: snapshot, today: today)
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
            origin: configuration.apiOrigin,
            session: session,
            store: store,
            siteStoreFile: .persistent(apiOrigin: configuration.apiOrigin)
        ).load()
    }
}
