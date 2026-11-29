import Foundation
@testable import PWUsageCore
import Testing

@Suite("Solar Health Wasm parity")
struct SolarHealthWasmParityTests {
    private struct Fixture: Decodable {
        let timestamps: [Date]
        let solarWh: [Double]
        let latitude: Double
        let longitude: Double
        let timeZone: String
        let now: Date
        let manual: ManualSolarLayout
        let detected: DetectedSolarLayout
    }

    @Test("Insufficient history withholds the score and trend without weather", arguments: [true, false])
    func insufficientHistory(useManual: Bool) throws {
        let url = try #require(Bundle.module.url(
            forResource: "solar-health-wasm", withExtension: "json", subdirectory: "Fixtures"
        ))
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        let fixture = try decoder.decode(Fixture.self, from: Data(contentsOf: url))
        let manual = useManual ? fixture.manual : nil
        let reference = try #require(SolarHealthReference(manual: manual, detected: fixture.detected))
        let timeZone = try #require(TimeZone(identifier: fixture.timeZone))
        let first = try #require(fixture.timestamps.first)
        let last = try #require(fixture.timestamps.last)
        #expect(reference.planes(on: first).count == 1)
        #expect(reference.planes(on: last).count == (useManual ? 2 : 1))

        let place = SolarHealthYearFit.Place(
            reference: reference, latitude: fixture.latitude, longitude: fixture.longitude, timeZone: timeZone
        )
        let samples = zip(fixture.timestamps, fixture.solarWh).map { (timestamp: $0, solarWh: $1) }
        let result = try SolarHealthPass.compute(
            samples: samples, place: place, context: .init(now: fixture.now), checkCancellation: {}
        )
        let report = SolarHealthClassifier.classify(result, manual: manual, now: fixture.now)
        #expect(report.source == (useManual ? .manual : .detected))
        #expect(report.healthScore == nil)
        #expect(report.allFindings.isEmpty)
        #expect(report.changeOverTime.years.isEmpty)
        #expect(!report.changeOverTime.hasEnoughHistoryForTrend)
    }
}
