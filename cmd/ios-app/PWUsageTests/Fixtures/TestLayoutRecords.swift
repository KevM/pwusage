import Foundation
@testable import PWUsage
import PWUsageCore

/// Seeds a `ServerSolarLayoutRecords` cache from layout records, the way the server would answer
/// after a location save, a detection or a manual layout. Each change is adopted as a server body,
/// so readers of `target` see exactly what they would read from the server. Without a target it is
/// an in-memory record source of its own.
actor TestLayoutRecords: SolarLayoutRecordSource {
    private let target: ServerSolarLayoutRecords?
    private var records: [SolarForecastSiteScope: SolarLayoutRecord] = [:]

    init(target: ServerSolarLayoutRecords? = nil) {
        self.target = target
    }

    func record(scope: SolarForecastSiteScope) -> SolarLayoutRecord? {
        records[scope]
    }

    /// A new location drops a result found for another one, as the server does.
    func setLocation(_ location: SolarHomeLocation, scope: SolarForecastSiteScope, at date: Date = .now) async throws {
        var value = records[scope] ?? SolarLayoutRecord()
        if !solarLocationsShareCoordinates(value.location, location.rounded) {
            value.result = nil
            value.detectedAt = nil
            value.attemptedAt = nil
            value.detectorVersion = nil
            value.resultLocation = nil
        }
        value.location = location.rounded
        value.locationSetAt = date
        try await store(value, scope: scope)
    }

    func setManualLayout(
        _ layout: ManualSolarLayout?, scope: SolarForecastSiteScope, at date: Date = .now
    ) async throws {
        var value = records[scope] ?? SolarLayoutRecord()
        value.manualLayout = layout
        value.manualSetAt = date
        try await store(value, scope: scope)
    }

    /// Stores a detection found for `location`; nothing changes when the record has moved since.
    func saveResult(
        _ result: DetectedSolarLayout, scope: SolarForecastSiteScope, for location: SolarHomeLocation, at date: Date
    ) async throws {
        guard var value = records[scope], solarLocationsShareCoordinates(value.location, location.rounded) else {
            return
        }
        value.result = result
        value.detectedAt = date
        value.attemptedAt = date
        value.detectorVersion = SolarLayoutDetector.version
        value.resultLocation = value.location
        try await store(value, scope: scope)
    }

    /// The server holds no layout for the site.
    func remove(scope: SolarForecastSiteScope) async throws {
        records[scope] = nil
        try await target?.adopt(try SolarSetupFixture.data(record: nil), etag: nil, scope: scope)
    }

    private func store(_ value: SolarLayoutRecord, scope: SolarForecastSiteScope) async throws {
        records[scope] = value
        let body = try SolarSetupFixture.data(record: value, siteID: scope.siteID)
        try await target?.adopt(body, etag: nil, scope: scope)
    }
}

extension SolarSetupFixture {
    /// The shared fixture body with its layout row replaced by `record` (none when nil).
    static func data(record: SolarLayoutRecord?, siteID: String = "site-a") throws -> Data {
        var root = try fixtureRoot()
        guard let record else {
            root["solarLayout"] = NSNull()
            return try JSONSerialization.data(withJSONObject: root)
        }
        var row: [String: Any] = ["siteId": siteID, "revealOwed": false]
        func put(_ key: String, _ value: Any?) { row[key] = value ?? NSNull() }
        put("latitude", record.location?.latitude)
        put("longitude", record.location?.longitude)
        put("locationSource", record.location?.source.rawValue)
        put("locationSetAt", record.locationSetAt.map(timestamp))
        put("result", try record.result.map(jsonObject))
        put("status", record.result?.status.rawValue)
        put("detectedAt", record.detectedAt.map(timestamp))
        put("attemptedAt", record.attemptedAt.map(timestamp))
        put("detectorVersion", record.detectorVersion)
        put("resultLatitude", record.resultLocation?.latitude)
        put("resultLongitude", record.resultLocation?.longitude)
        put("resultLocationSource", record.resultLocation?.source.rawValue)
        put("manualLayout", try record.manualLayout.map {
            try jsonObject(ServerManualLayout($0, calendar: .current))
        })
        put("manualSetAt", record.manualSetAt.map(timestamp))
        root["solarLayout"] = row
        return try JSONSerialization.data(withJSONObject: root)
    }

    private static func jsonObject(_ value: some Encodable) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    private static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
}
