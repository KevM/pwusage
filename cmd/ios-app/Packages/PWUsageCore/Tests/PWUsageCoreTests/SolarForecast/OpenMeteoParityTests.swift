import Foundation
@testable import PWUsageCore
import Testing

@Suite("Native Open-Meteo forecast matches the web parity fixture")
struct OpenMeteoParityTests {
    private struct Fixture: Decodable {
        let siteTimeZone: String
        let now: Date
        let windowEnd: Date
        let coverageStart: Date
        let coverageEnd: Date
        let missingHour: Date
        let location: SolarHomeLocation
        let manualLayout: ManualSolarLayout
        let actuals: [MobileSolarActualsHour]
        let rawPowerKw: [Double]
        let correctedPowerKw: [Double]
    }

    @Test func matchedWeatherAndCorrection() async throws {
        let url = try #require(Bundle.module.url(
            forResource: "matched-open-meteo", withExtension: "json", subdirectory: "Fixtures/SolarForecast"))
        let data = try Data(contentsOf: url)
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        let fixture = try decoder.decode(Fixture.self, from: data)
        let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let weather = try JSONSerialization.data(withJSONObject: try #require(json["weather"]))
        let zone = try #require(TimeZone(identifier: fixture.siteTimeZone))
        let record = SolarLayoutRecord(location: fixture.location, manualLayout: fixture.manualLayout)
        guard case .enabled(let location?, let layout?, nil) = record.response(historyEnabled: true) else {
            Issue.record("Expected shared manual layout to be forecastable")
            return
        }
        let clock = MutableSolarClock(fixture.now)
        let harness = OpenMeteoHarness(clock: clock, body: weather)
        let request = SolarForecastRequest(
            scope: SolarProviderFixture.scopeA, siteTimeZone: zone,
            window: DateInterval(start: fixture.now, end: fixture.windowEnd),
            manual: false, layout: layout, location: location)
        let history = SolarForecastHistory(file: InMemorySolarFile(), clock: clock)
        let service = SolarForecastService(providers: [harness.provider], history: history, clock: clock)
        let config = await harness.provider.configuration(for: request)
        await seedHistory(history, fingerprint: config.fingerprint, actuals: fixture.actuals)
        let corrected = try #require(await service.publication(for: request, actuals: fixture.actuals))
        let raw = try #require(await service.publication(for: request, actuals: []))
        #expect(raw.coverage == DateInterval(start: fixture.coverageStart, end: fixture.coverageEnd))
        #expect(raw.intervals.count == 97)
        #expect(raw.intervals.allSatisfy { $0.periodEnd.timeIntervalSince($0.periodStart) == 3600 })
        #expect(!raw.intervals.contains { $0.periodStart == fixture.missingHour })
        #expect(raw.correction == .identity)
        #expect(corrected.correction.sameDayFactors == [13: 0.8])
        #expect(corrected.correction.dayAheadFactors == [13: 1.28])
        let sparse = try #require(await service.publication(for: request, actuals: Array(fixture.actuals.prefix(1))))
        #expect(sparse.correction.sameDayFactors.isEmpty)
        #expect(sparse.correction.dayAheadFactors.isEmpty)
        #expect(sparse.correction.sameDaySamples == 1)
        #expect(sparse.correction.dayAheadSamples == 1)
        expectPower(raw.intervals, matches: fixture.rawPowerKw)
        expectPower(corrected.intervals, matches: fixture.correctedPowerKw)
        expectPower(sparse.intervals, matches: fixture.correctedPowerKw)
        #expect(await harness.transport.requests.count == 1)
    }

    private func expectPower(_ intervals: [SolarForecastInterval], matches powers: [Double]) {
        #expect(intervals.count == powers.count)
        for (interval, power) in zip(intervals, powers) {
            #expect(abs(interval.powerKw - power) < 1e-8)
        }
    }

    private func seedHistory(
        _ history: SolarForecastHistory, fingerprint: String, actuals: [MobileSolarActualsHour]
    ) async {
        let identity = SolarForecastHistoryIdentity(
            accountScopeID: SolarProviderFixture.scopeA.accountScopeID, siteID: SolarProviderFixture.scopeA.siteID,
            providerID: .openMeteo, fingerprint: fingerprint)
        for actual in actuals {
            for (lead, power) in [(1.0, 4.0), (26.0, 2.5)] {
                await history.record(
                    identity: identity,
                    intervals: SolarProviderFixture.intervals(from: actual.hourStart, hours: 1, powerKw: power),
                    fetchedAt: actual.hourStart.addingTimeInterval(-lead * 3600))
            }
        }
    }
}
