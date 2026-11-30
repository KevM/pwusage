import Foundation
@testable import PWUsageCore
import Testing

@Suite("Manual Solar Layout record")
struct ManualSolarLayoutRecordTests {
    private let locA = SolarHomeLocation(latitude: 37.77, longitude: -122.41, source: .device)

    // MARK: - Record

    @Test("A record stored before manual layouts decodes with no manual layout")
    func legacyRecordDecodes() throws {
        let legacy = """
        {"location":{"latitude":37.77,"longitude":-122.41,"source":"device"},"locationSetAt":100}
        """
        let record = try JSONDecoder().decode(SolarLayoutRecord.self, from: Data(legacy.utf8))
        #expect(record.location == locA)
        #expect(record.manualLayout == nil)
        #expect(record.manualSetAt == nil)
    }

    @Test("A manual layout survives a JSON round trip")
    func jsonRoundTrip() throws {
        let record = SolarLayoutRecord(
            location: locA, locationSetAt: Date(timeIntervalSince1970: 1),
            manualLayout: Self.layout(), manualSetAt: Date(timeIntervalSince1970: 5))
        let decoded = try JSONDecoder().decode(SolarLayoutRecord.self, from: JSONEncoder().encode(record))
        #expect(decoded == record)
    }

    static func layout(label: String = "Original 2016 install") -> ManualSolarLayout {
        ManualSolarLayoutFixtures.layout(label: label)
    }
}
