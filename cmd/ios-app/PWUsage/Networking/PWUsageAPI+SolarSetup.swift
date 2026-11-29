import Foundation
import PWUsageCore

/// What a read or write of the server's solar setup answered.
enum SolarSystemFetch: Equatable, Sendable {
    /// The server's copy still matches the `If-None-Match` the app sent.
    case notModified
    /// The decoded body, its raw bytes for the on-device cache, and the `ETag` to send back verbatim.
    case body(ServerSolarSystem, data: Data, etag: String?)
}

/// What the one-time import answered: the decoded body, its raw bytes for the cache and its `ETag`.
struct SolarSetupImport: Equatable, Sendable {
    let result: ServerSolarImport
    let data: Data
    let etag: String?
}

/// The answer to an onboarding nudge.
enum SolarSetupNudge: Equatable, Sendable {
    case accepted
    case rateLimited(retryAfter: TimeInterval)
}

/// The server's per-site solar setup routes: location, manual layout, the one-time import and
/// onboarding progress. Writes never answer `.notModified`.
protocol SolarSetupAPI: Sendable {
    func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch
    func saveLocation(_ location: SolarHomeLocation, siteID: String) async throws -> SolarSystemFetch
    func clearLocation(siteID: String) async throws -> SolarSystemFetch
    func saveManualLayout(_ layout: ServerManualLayout, siteID: String) async throws -> SolarSystemFetch
    func clearManualLayout(siteID: String) async throws -> SolarSystemFetch
    func importSolarSetup(
        _ upload: SolarSetupUpload, siteID: String
    ) async throws -> SolarSetupImport
    func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge
    func restartOnboarding(siteID: String) async throws -> SolarSystemFetch
}

extension PWUsageAPI: SolarSetupAPI {
    /// Seconds to wait when a 529 carries no usable `Retry-After`.
    private static let nudgeFallbackWait: TimeInterval = 60

    func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch {
        var url = try makeSiteURL(siteID: siteID, suffix: "solar-system")
        if acknowledgingReveal {
            guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
                throw PWUsageAPIError.invalidResponse
            }
            components.queryItems = [URLQueryItem(name: "ackReveal", value: "1")]
            guard let revealURL = components.url else { throw PWUsageAPIError.invalidResponse }
            url = revealURL
        }
        var request = URLRequest(url: url)
        if let etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let (data, http) = try await send(request)
        if http.statusCode == 304, etag != nil { return .notModified }
        return try systemBody(http, data: try check(http, data: data))
    }

    func saveLocation(_ location: SolarHomeLocation, siteID: String) async throws -> SolarSystemFetch {
        try await write("PUT", "solar-layout/location", siteID: siteID, body: location)
    }

    func clearLocation(siteID: String) async throws -> SolarSystemFetch {
        try await write("DELETE", "solar-layout/location", siteID: siteID)
    }

    func saveManualLayout(_ layout: ServerManualLayout, siteID: String) async throws -> SolarSystemFetch {
        try await write("PUT", "solar-layout/manual", siteID: siteID, body: layout)
    }

    func clearManualLayout(siteID: String) async throws -> SolarSystemFetch {
        try await write("DELETE", "solar-layout/manual", siteID: siteID)
    }

    func importSolarSetup(
        _ upload: SolarSetupUpload, siteID: String
    ) async throws -> SolarSetupImport {
        let request = try solarSetupRequest("POST", "solar-layout/import", siteID: siteID, body: upload)
        let (data, http) = try await send(request)
        let body = try check(http, data: data)
        do {
            let result = try MobileContractDecoder.make().decode(ServerSolarImport.self, from: body)
            return SolarSetupImport(result: result, data: body, etag: http.value(forHTTPHeaderField: "ETag"))
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge {
        let request = try solarSetupRequest("POST", "onboarding/step", siteID: siteID)
        let (data, http) = try await send(request)
        if http.statusCode == 529 {
            let wait = http.value(forHTTPHeaderField: "Retry-After").flatMap {
                UInt($0.trimmingCharacters(in: .whitespaces)).map { TimeInterval($0) }
            }
            return .rateLimited(retryAfter: wait ?? Self.nudgeFallbackWait)
        }
        _ = try check(http, data: data)
        return .accepted
    }

    func restartOnboarding(siteID: String) async throws -> SolarSystemFetch {
        try await write("POST", "onboarding/restart", siteID: siteID)
    }

    private func write(
        _ method: String, _ suffix: String, siteID: String, body: (any Encodable)? = nil
    ) async throws -> SolarSystemFetch {
        let request = try solarSetupRequest(method, suffix, siteID: siteID, body: body)
        let (data, http) = try await send(request)
        return try systemBody(http, data: try check(http, data: data))
    }

    private func solarSetupRequest(
        _ method: String, _ suffix: String, siteID: String, body: (any Encodable)? = nil
    ) throws -> URLRequest {
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: suffix))
        request.httpMethod = method
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try SolarSetupUpload.makeEncoder().encode(body)
        }
        return request
    }

    private func systemBody(_ http: HTTPURLResponse, data: Data) throws -> SolarSystemFetch {
        do {
            let system = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
            return .body(system, data: data, etag: http.value(forHTTPHeaderField: "ETag"))
        } catch { throw PWUsageAPIError.invalidResponse }
    }
}
