import Foundation
import OSLog
import PWUsageCore

private final class DemoSolarBundleToken {}

private let demoSolarLogger = Logger(subsystem: "fm.rodeo.pwusage", category: "demo-solar-setup")

/// The sample home's solar setup: an in-memory server for the demo. It starts from the bundled
/// `demo-solar-system.json` and applies the owner's writes to it, so saving a location or a
/// manual layout works in Demo Mode with no network.
actor DemoSolarSetupAPI: SolarSetupAPI {
    private var body: [String: Any]
    private var revision = 0

    init?(bundled data: Data? = DemoSolarSetupAPI.bundledData()) {
        guard let data, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        body = object
    }

    /// The bundled body, or nil (logged) when it is missing or does not decode.
    static func bundledData() -> Data? {
        let url = Bundle(for: DemoSolarBundleToken.self).url(forResource: "demo-solar-system", withExtension: "json")
        guard let url, let data = try? Data(contentsOf: url),
              (try? MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)) != nil else {
            demoSolarLogger.error("The demo solar setup fixture is missing or does not decode")
            assertionFailure("demo-solar-system.json is missing or does not decode")
            return nil
        }
        return data
    }

    /// The server rounds a location to two decimals.
    private static func rounded(_ value: Double) -> Double { (value * 100).rounded() / 100 }

    func fetchSolarSystem(siteID _: String, etag _: String?, acknowledgingReveal _: Bool) async throws
        -> SolarSystemFetch { try current() }

    func saveLocation(_ location: SolarHomeLocation, siteID _: String) async throws -> SolarSystemFetch {
        edit { layout, presentation in
            layout["latitude"] = Self.rounded(location.latitude)
            layout["longitude"] = Self.rounded(location.longitude)
            layout["locationSource"] = location.source.rawValue
            layout["locationSetAt"] = Self.timestamp(Date())
            presentation["hasLocation"] = true
        }
        return try current()
    }

    func clearLocation(siteID _: String) async throws -> SolarSystemFetch {
        edit { layout, presentation in
            for key in ["latitude", "longitude", "locationSource", "locationSetAt"] { layout[key] = NSNull() }
            presentation["hasLocation"] = false
        }
        return try current()
    }

    func saveManualLayout(_ layout: ServerManualLayout, siteID _: String) async throws -> SolarSystemFetch {
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(layout))
        edit { row, presentation in
            row["manualLayout"] = encoded
            row["manualSetAt"] = Self.timestamp(Date())
            presentation["hasManualLayout"] = true
        }
        return try current()
    }

    func clearManualLayout(siteID _: String) async throws -> SolarSystemFetch {
        edit { row, presentation in
            row["manualLayout"] = NSNull()
            row["manualSetAt"] = NSNull()
            presentation["hasManualLayout"] = false
        }
        return try current()
    }

    func importSolarSetup(_: SolarSetupUpload, siteID _: String) async throws -> SolarSetupImport {
        throw PWUsageAPIError.invalidResponse
    }

    func nudgeOnboarding(siteID _: String) async throws -> SolarSetupNudge { .accepted }

    func restartOnboarding(siteID _: String) async throws -> SolarSystemFetch { try current() }

    // MARK: - Private

    private static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    private func edit(_ change: (inout [String: Any], inout [String: Any]) -> Void) {
        var layout = body["solarLayout"] as? [String: Any] ?? [:]
        var presentation = body["presentation"] as? [String: Any] ?? [:]
        change(&layout, &presentation)
        body["solarLayout"] = layout
        body["presentation"] = presentation
    }

    private func current() throws -> SolarSystemFetch {
        let data = try JSONSerialization.data(withJSONObject: body)
        let system = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
        revision += 1
        return .body(system, data: data, etag: "\"demo-\(revision)\"")
    }
}

/// Builds the in-memory solar setup the demo and the previews read.
enum DemoSolarSetup {
    /// An offline setup holding `data` for `scope`, and the API that edits it (nil for read-only).
    static func records(
        seed data: Data?, scope: SolarForecastSiteScope, directory: URL, api: (any SolarSetupAPI)?
    ) -> ServerSolarLayoutRecords {
        var seed: [SolarForecastSiteScope: ServerSolarSystemCache.Entry] = [:]
        if let data { seed[scope] = .init(body: data, etag: nil, fetchedAt: Date()) }
        let accountScopeID = scope.accountScopeID
        return ServerSolarLayoutRecords(
            api: api,
            cache: ServerSolarSystemCache(directory: directory, seed: seed),
            legacy: nil,
            environment: .init(
                isUploadConfirmed: { _ in true }, activeAccountScopeID: { accountScopeID },
                calendar: .current, now: Date.init
            )
        )
    }

    /// The bundled demo body with `change` applied, for previews that need another home.
    static func bundledData(editing change: (inout [String: Any]) -> Void) -> Data? {
        guard let data = DemoSolarSetupAPI.bundledData(),
              var object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        change(&object)
        return try? JSONSerialization.data(withJSONObject: object)
    }
}
