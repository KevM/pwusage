import Foundation

/// The body a phone sends once to `POST /api/site/[id]/solar-layout/import`, so the server learns
/// what the phone already had. The server decides what to keep (`validateSolarSetupUpload` and the
/// import's conditional merge in `solar-layout-repo.ts`), so this type sends whatever the phone holds
/// that the server could use: an estimated location, a cleared manual layout and a result without a
/// result location are left out, and nothing else is filtered on the phone.
public struct SolarSetupUpload: Encodable, Equatable, Sendable {
    public struct Location: Encodable, Equatable, Sendable {
        public let latitude: Double
        public let longitude: Double
        public let source: SolarLocationSource
    }

    public struct Result: Encodable, Equatable, Sendable {
        public let result: DetectedSolarLayout
        public let detectedAt: Date
        public let detectorVersion: Int
        public let resultLatitude: Double
        public let resultLongitude: Double
        public let resultLocationSource: SolarLocationSource
    }

    public let location: Location?
    public let manualLayout: ServerManualLayout?
    public let result: Result?

    public init(record: SolarLayoutRecord?, calendar: Calendar) {
        location = Self.location(record?.location)
        manualLayout = Self.manualLayout(record?.manualLayout, calendar: calendar)
        result = Self.result(record)
    }

    public var isEmpty: Bool {
        location == nil && manualLayout == nil && result == nil
    }

    /// The encoder for this body: ISO 8601 dates with fractional seconds, as the server's JSON uses.
    public static func makeEncoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            var container = encoder.singleValueContainer()
            try container.encode(formatter.string(from: date))
        }
        return encoder
    }

    private static func location(_ location: SolarHomeLocation?) -> Location? {
        guard let location, location.source != .estimated else { return nil }
        return Location(latitude: location.latitude, longitude: location.longitude, source: location.source)
    }

    /// A local clear keeps its date on the phone but has no systems, so it is not uploaded.
    private static func manualLayout(_ layout: ManualSolarLayout?, calendar: Calendar) -> ServerManualLayout? {
        guard let layout, !layout.systems.isEmpty else { return nil }
        return ServerManualLayout(layout, calendar: calendar)
    }

    private static func result(_ record: SolarLayoutRecord?) -> Result? {
        guard let record, let result = record.result, let detectedAt = record.detectedAt,
              let detectorVersion = record.detectorVersion, let resultLocation = record.resultLocation else {
            return nil
        }
        return Result(
            result: result,
            detectedAt: detectedAt,
            detectorVersion: detectorVersion,
            resultLatitude: resultLocation.latitude,
            resultLongitude: resultLocation.longitude,
            resultLocationSource: resultLocation.source
        )
    }
}
