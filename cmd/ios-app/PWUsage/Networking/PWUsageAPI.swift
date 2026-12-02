import Foundation
import os
import PWUsageCore

final class PWUsageAPI: MobileAuthAPI, Sendable {
    let origin: URL
    /// Not private so tests can pin the session policy the default initializer builds.
    let session: URLSession
    /// Downloads from presigned storage links: no cookies, credentials or cache.
    let fileSession: URLSession
    let appVersion: String?
    private let updateRequiredHandler: OSAllocatedUnfairLock<(@Sendable (AppUpdateRequirement) -> Void)?>

    init(
        configuration: AppConfiguration,
        session: URLSession? = nil,
        fileSession: URLSession? = nil,
        appVersion: String? = SharedWebSession.appVersionHeaderValue(),
        onUpdateRequired: (@Sendable (AppUpdateRequirement) -> Void)? = nil
    ) {
        origin = configuration.apiOrigin
        self.appVersion = appVersion
        updateRequiredHandler = OSAllocatedUnfairLock(initialState: onUpdateRequired)
        self.fileSession = fileSession ?? URLSession(configuration: Self.makeFileSessionConfiguration())
        if let session {
            self.session = session
        } else {
            let storage = SharedWebSession.cookieStorage()
            SharedWebSession.migrateSession(for: origin, from: .shared, to: storage)
            self.session = SharedWebSession.makeSession(cookieStorage: storage)
        }
    }

    func setUpdateRequiredHandler(_ handler: (@Sendable (AppUpdateRequirement) -> Void)?) {
        updateRequiredHandler.withLock { $0 = handler }
    }

    func fetchSites() async throws -> [MobileSite] {
        let data = try await request(path: "/api/sites")
        do {
            return try MobileContractDecoder.make().decode([MobileSite].self, from: data)
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchLive(siteID: String) async throws -> MobileLiveResponse {
        try await fetchLive(siteID: siteID, refresh: false)
    }

    func fetchLive(siteID: String, refresh: Bool) async throws -> MobileLiveResponse {
        try await fetchLive(siteID: siteID, refresh: refresh, historyCheck: false, reusing: nil)
    }

    func fetchLive(
        siteID: String, refresh: Bool, historyCheck: Bool, reusing cached: MobileLiveResponse?
    ) async throws -> MobileLiveResponse {
        var extra = [URLQueryItem(name: "view", value: "mobile")]
        if refresh { extra.append(URLQueryItem(name: "refresh", value: "1")) }
        if historyCheck { extra.append(URLQueryItem(name: "historyCheck", value: "1")) }
        let revision = cached?.site.id == siteID ? cached?.historyRevision : nil
        if let revision { extra.append(URLQueryItem(name: "knownHistoryRevision", value: revision)) }
        let url = try makeSiteURL(siteID: siteID, suffix: "live", queryItems: extra)
        let (body, http) = try await send(URLRequest(url: url))
        if http.statusCode == 304, revision != nil, var cached {
            let header = http.value(forHTTPHeaderField: "X-PWUsage-History-Refresh")
            cached.historyRefresh = header.flatMap(MobileLiveResponse.HistoryRefreshStatus.init(rawValue:))
                .map { .init(status: $0) }
            return try cached.validating(siteID: siteID)
        }
        let data = try check(http, data: body)
        do {
            return try MobileContractDecoder.make().decode(MobileLiveResponse.self, from: data)
                .validating(siteID: siteID)
        } catch let error as MobileLiveResponse.ContractError {
            throw error
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "power")
        let data = try await request(url: url)
        do {
            return try MobileContractDecoder.make().decode(MobileLivePowerResponse.self, from: data)
                .validating(siteID: siteID)
        } catch let error as MobileLiveResponse.ContractError { throw error } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func refreshToday(
        siteID: String,
        request: SiteTodayRefreshRequest
    ) async throws -> SiteTodayRefreshResponse {
        var outgoing = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "days/today/refresh"))
        outgoing.httpMethod = "POST"
        outgoing.setValue("application/json", forHTTPHeaderField: "Content-Type")
        outgoing.httpBody = try JSONEncoder().encode(request)
        let (body, http) = try await send(outgoing)
        let data = try check(http, data: body)
        do {
            return try MobileContractDecoder.make().decode(SiteTodayRefreshResponse.self, from: data)
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        try await fetchBill(siteID: siteID, reusing: nil)
    }

    func fetchBill(siteID: String, reusing cached: MobileBillResponse?) async throws -> MobileBillResponse {
        let revision = cached?.site.id == siteID ? cached?.revision : nil
        let extra = [URLQueryItem(name: "outlook", value: "1"),
                     URLQueryItem(name: "knownRevision", value: revision ?? "")]
        let url = try makeSiteURL(siteID: siteID, suffix: "bill-summary", queryItems: extra)
        let (body, http) = try await send(URLRequest(url: url))
        if http.statusCode == 304, revision != nil, let cached {
            return try cached.validating(siteID: siteID)
        }
        let data = try check(http, data: body)
        do {
            return try MobileContractDecoder.make().decode(MobileBillResponse.self, from: data)
                .validating(siteID: siteID)
        } catch let error as MobileBillResponse.ContractError {
            throw error
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchBatteryHold(siteID: String) async throws -> BatteryHoldResponse {
        let data = try await request(url: makeSiteURL(siteID: siteID, suffix: "battery-hold"))
        do {
            return try MobileContractDecoder.make().decode(BatteryHoldResponse.self, from: data)
                .validating(siteID: siteID)
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func setBillingDay(siteID: String, day: Int) async throws -> MobileBillingDay {
        guard MobileBillingDay.validDays.contains(day) else { throw PWUsageAPIError.invalidResponse }
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "billing-day"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(BillingDayRequest(billingDay: day))
        let data = try await perform(request)
        do {
            return try JSONDecoder().decode(MobileBillingDay.self, from: data)
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func sendBatteryHoldCommand(siteID: String, command: BatteryHoldCommand) async throws -> BatteryHoldCommandResult {
        if case .park(let choice) = command, !choice.isValid { throw PWUsageAPIError.invalidResponse }
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "battery-hold"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(command)
        let data = try await perform(request)
        do {
            return try MobileContractDecoder.make().decode(BatteryHoldCommandResult.self, from: data)
                .validating(siteID: siteID, command: command)
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func registerBatteryHoldActivity(siteID: String, registration: BatteryHoldActivityRegistration) async throws {
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "battery-hold/activities"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(registration)
        _ = try await perform(request)
    }

    func unregisterBatteryHoldActivity(siteID: String, registrationID: UUID) async throws {
        let url = try makeSiteURL(siteID: siteID, suffix: "battery-hold/activities")
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw PWUsageAPIError.invalidResponse
        }
        components.queryItems = [URLQueryItem(name: "registrationId", value: registrationID.uuidString.lowercased())]
        guard let deleteURL = components.url else { throw PWUsageAPIError.invalidResponse }
        var request = URLRequest(url: deleteURL)
        request.httpMethod = "DELETE"
        _ = try await perform(request)
    }

    func makeSiteURL(siteID: String, suffix: String, queryItems: [URLQueryItem] = []) throws -> URL {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/%?#"))
        guard !siteID.isEmpty, let encodedID = siteID.addingPercentEncoding(withAllowedCharacters: allowed),
              var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw PWUsageAPIError.invalidResponse
        }
        components.percentEncodedPath = "/api/site/\(encodedID)/\(suffix)"
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        components.fragment = nil
        guard let url = components.url else { throw PWUsageAPIError.invalidResponse }
        return url
    }

    func fetchLoadPlanningContext(siteID: String) async throws -> MobileLoadPlanningContextResponse {
        let url = try makeSiteURL(siteID: siteID, suffix: "load-planning-context")
        let data = try await request(url: url)
        do {
            return try MobileContractDecoder.make().decode(MobileLoadPlanningContextResponse.self, from: data)
        } catch let error as MobileLoadPlanningContextResponse.ContractError {
            throw error
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchSiteDays(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> SiteDaysResponse {
        var items = [URLQueryItem(name: "from", value: from)]
        if let changedSince {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            items.append(URLQueryItem(name: "changedSince", value: formatter.string(from: changedSince)))
        }
        let base = try makeSiteURL(siteID: siteID, suffix: "days")
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        components?.queryItems = items
        guard let url = components?.url else { throw PWUsageAPIError.invalidResponse }
        let data = try await request(url: url)
        do { return try MobileContractDecoder.make().decode(SiteDaysResponse.self, from: data) } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fillSiteDays(siteID: String, from: String, days: Int) async throws -> SiteDaysFill {
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: "days"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(FillRequest(from: from, days: days))
        let (data, http) = try await send(request)
        if let failure = Self.fillFailure(http, data: data, now: Date()) { throw failure }
        let body = try check(http, data: data)
        do { return try MobileContractDecoder.make().decode(SiteDaysFill.self, from: body) } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    /// A throttle, token backoff or reconnect, typed with its deadline; nil for any other answer.
    private static func fillFailure(_ http: HTTPURLResponse, data: Data, now: Date) -> SiteDaysFillError? {
        let failure = try? MobileContractDecoder.make().decode(FillFailure.self, from: data)
        let headerWait = http.value(forHTTPHeaderField: "Retry-After").flatMap { value in
            UInt(value.trimmingCharacters(in: .whitespaces)).map { TimeInterval($0) }
        }
        switch (http.statusCode, failure?.code) {
        case (529, _):
            if let retryAt = failure?.retryAt {
                return .rateLimited(retryAt: retryAt, isFallback: failure?.retryAfterSource == "fallback")
            }
            return .rateLimited(
                retryAt: now.addingTimeInterval(headerWait ?? SiteDaysFillError.fallbackWait),
                isFallback: headerWait == nil)
        case (503, "TESLA_REFRESH_BACKOFF"):
            let wait = headerWait ?? SiteDaysFillError.fallbackWait
            return .teslaUnavailable(retryAt: now.addingTimeInterval(wait))
        case (409, "TESLA_CONNECTION_REQUIRED"):
            return .teslaReconnectRequired
        default:
            return nil
        }
    }

    func exchangeSession(_ exchange: MobileSessionExchange) async throws -> MobileSessionCredential {
        let url = try makeURL(path: "/api/mobile/session")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(exchange)
        // URLSession must not store this response's Set-Cookie on its own: a sign-in
        // cancelled while the request is in flight would otherwise still sign the app in,
        // and could replace the session it already had. The caller stores it instead.
        request.httpShouldHandleCookies = false
        let (body, http) = try await send(request)
        let data = try check(http, data: body)
        guard (try? JSONDecoder().decode(SessionResponse.self, from: data).succeeded) == true else {
            throw PWUsageAPIError.invalidResponse
        }
        let headers = http.allHeaderFields.reduce(into: [String: String]()) { fields, field in
            if let name = field.key as? String, let value = field.value as? String { fields[name] = value }
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: headers, for: url)
            .filter { $0.name == "site_auth" && !$0.value.isEmpty }
        guard !cookies.isEmpty else { throw PWUsageAPIError.invalidResponse }
        return MobileSessionCredential(cookies: cookies)
    }

    func store(_ credential: MobileSessionCredential) {
        for cookie in credential.cookies {
            cookieStorage.setCookie(cookie)
        }
    }

    func logout() async throws {
        let url = try makeURL(path: "/logout")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        // The local cookie is cleared before this request. Its response's cookie deletion
        // must not reach the jar later, where it could remove a newer sign-in's session.
        request.httpShouldHandleCookies = false
        _ = try await perform(request)
    }

    func clearSiteAuthCookie() {
        guard let cookies = cookieStorage.cookies(for: origin) else { return }
        for cookie in cookies where cookie.name == "site_auth" {
            cookieStorage.deleteCookie(cookie)
        }
    }

    private var cookieStorage: HTTPCookieStorage {
        session.configuration.httpCookieStorage ?? .shared
    }

    private func request(path: String) async throws -> Data {
        try await request(url: makeURL(path: path))
    }

    func request(url: URL) async throws -> Data {
        try await perform(URLRequest(url: url))
    }

    func perform(_ request: URLRequest) async throws -> Data {
        let (data, http) = try await send(request)
        return try check(http, data: data)
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var outgoing = request
        if let appVersion, !appVersion.isEmpty {
            outgoing.setValue(appVersion, forHTTPHeaderField: SharedWebSession.appVersionHeaderField)
        }
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: outgoing)
        } catch let error as URLError where error.code == .cancelled {
            // The task asking was cancelled (a screen went away or reloaded): callers skip a
            // CancellationError, whereas URLError.cancelled would show as "cancelled".
            throw CancellationError()
        }
        guard let http = response as? HTTPURLResponse else { throw PWUsageAPIError.invalidResponse }
        if http.statusCode == 426 { throw handleUpdateRequired(data: data) }
        return (data, http)
    }

    func check(_ http: HTTPURLResponse, data: Data) throws -> Data {
        guard (200 ..< 300).contains(http.statusCode) else {
            if http.statusCode == 401 { throw PWUsageAPIError.signInRequired }
            if http.statusCode == 426 { throw handleUpdateRequired(data: data) }
            if (500 ..< 600).contains(http.statusCode) {
                throw PWUsageAPIError.recoverableServerError(statusCode: http.statusCode)
            }
            let failure = try? JSONDecoder().decode(ErrorResponse.self, from: data)
            let message = failure?.code == "TESLA_CONNECTION_REQUIRED" ? failure?.code : failure?.error
            throw PWUsageAPIError.requestRejected(statusCode: http.statusCode, message: message)
        }
        return data
    }

    private func handleUpdateRequired(data: Data) -> PWUsageAPIError {
        let requirement = (try? JSONDecoder().decode(AppUpdateRequirement.self, from: data)) ?? .fallback
        let handler = updateRequiredHandler.withLock { $0 }
        handler?(requirement)
        return .updateRequired(requirement)
    }

    func makeURL(path: String, siteID: String? = nil, extra: [URLQueryItem] = []) throws -> URL {
        guard var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw PWUsageAPIError.invalidResponse
        }
        components.path = path
        var items = extra
        if let siteID { items.append(URLQueryItem(name: "siteId", value: siteID)) }
        components.queryItems = items.isEmpty ? nil : items
        guard let url = components.url else { throw PWUsageAPIError.invalidResponse }
        return url
    }

    private struct BillingDayRequest: Encodable { let billingDay: Int }
    private struct FillRequest: Encodable { let from: String; let days: Int }
    private struct FillFailure: Decodable { let code: String?; let retryAt: Date?; let retryAfterSource: String? }
    private struct ErrorResponse: Decodable { let error: String?; let code: String? }
}

/// The session health check answers `{"ok": bool}`. The property is spelled out
/// and mapped so decoding keeps the server's key.
private struct SessionResponse: Decodable {
    let succeeded: Bool
    private enum CodingKeys: String, CodingKey { case succeeded = "ok" }
}
