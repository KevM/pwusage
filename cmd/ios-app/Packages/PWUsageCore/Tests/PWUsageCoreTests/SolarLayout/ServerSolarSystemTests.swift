import Foundation
@testable import PWUsageCore
import Testing

@Suite("Server solar system wire types")
struct ServerSolarSystemTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(Bundle.module.url(
            forResource: name,
            withExtension: "json",
            subdirectory: "Fixtures"
        ))
        return try Data(contentsOf: url)
    }

    private func fixtureText(_ name: String) throws -> String {
        try #require(String(data: fixtureData(name), encoding: .utf8))
    }

    private func iso(_ text: String) throws -> Date {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return try #require(formatter.date(from: text))
    }

    @Test("The server system fixture decodes into the solar system body")
    func decodesServerFixture() throws {
        let system = try MobileContractDecoder.make()
            .decode(ServerSolarSystem.self, from: fixtureData("server-solar-system"))

        let layout = try #require(system.solarLayout)
        #expect(layout.latitude == 37.77)
        #expect(layout.longitude == -122.42)
        #expect(layout.locationSource == .device)
        #expect(layout.detectedAt == (try iso("2026-11-29T11:00:00.000Z")))
        #expect(layout.revealOwed)

        let result = try #require(layout.result)
        #expect(result.status == .detected)
        #expect(result.planes.count == 2)
        #expect(layout.detectorVersion == SolarLayoutDetector.version)

        let manual = try #require(layout.manualLayout)
        let main = try #require(manual.systems.first)
        #expect(main.label == "Main")
        #expect(main.faces.count == 2)
        #expect(main.faces[1].id == nil)
        #expect(main.faces[1].panelCount == 6)

        let onboarding = try #require(system.onboarding)
        #expect(onboarding.status == .active)
        #expect(onboarding.finishReason == nil)
        #expect(onboarding.waitReason == "tesla_limited")
        #expect(onboarding.nextAttemptAt == (try iso("2026-11-29T12:20:00.000Z")))
        #expect(onboarding.oldestChecked == "2026-10-29")
        #expect(onboarding.historyStart == "2023-11-28")

        let stored = try #require(system.storedHistory)
        #expect(stored.storedDays == 10)
        #expect(stored.earliestDay == "2026-11-19")

        let presentation = system.presentation
        #expect(presentation.phase == .foundImproving)
        #expect(presentation.downloadedDays == 10)
        #expect(presentation.producingDays == 9)
        #expect(presentation.clearDays == 4)
        #expect(presentation.days.count == 10)
        #expect(presentation.days[1].type == .cloudy)
        #expect(presentation.days[3].type == .noProduction)
        #expect(presentation.isOnboardingActive)
        #expect(presentation.hasManualLayout)
        #expect(presentation.wedgeAzimuthRange90 == [165, 195])
        #expect(presentation.teslaRetryAfter == (try iso("2026-11-29T12:45:00.000Z")))
    }

    @Test("The import fixture decodes the flat system body with its applied and rejected flags")
    func decodesImportFixture() throws {
        let decoded = try MobileContractDecoder.make()
            .decode(ServerSolarImport.self, from: fixtureData("server-solar-import"))

        #expect(decoded.applied.location)
        #expect(!decoded.applied.manualLayout)
        #expect(decoded.applied.result)
        #expect(decoded.rejected.location == nil)
        #expect(decoded.rejected.manualLayout == "Include at most 10 systems.")
        #expect(decoded.rejected.result == nil)
        #expect(decoded.system.solarLayout?.latitude == 37.77)
        #expect(decoded.system.presentation.phase == .foundImproving)
    }

    @Test("A missing rejected key decodes as all-nil rejections")
    func missingRejectedDecodesAsEmpty() throws {
        let object = try JSONSerialization.jsonObject(with: fixtureData("server-solar-import"))
        var dictionary = try #require(object as? [String: Any])
        dictionary.removeValue(forKey: "rejected")
        let data = try JSONSerialization.data(withJSONObject: dictionary)

        let decoded = try MobileContractDecoder.make().decode(ServerSolarImport.self, from: data)

        #expect(decoded.rejected == ServerSolarImport.Rejected())
        #expect(decoded.rejected.manualLayout == nil)
    }

    @Test("An unrecognised finish reason decodes as unknown")
    func unknownFinishReasonDecodes() throws {
        let text = try fixtureText("server-solar-system")
        let replaced = text.replacingOccurrences(
            of: "\"finishReason\": null",
            with: "\"finishReason\": \"something_new\""
        )
        #expect(replaced != text)

        let system = try MobileContractDecoder.make()
            .decode(ServerSolarSystem.self, from: Data(replaced.utf8))

        #expect(system.onboarding?.finishReason == .unknown)
    }
    @Test("An unrecognised phase, status or pause reason decodes as unknown")
    func unknownPhaseStatusAndPauseReasonDecode() throws {
        let text = try fixtureText("server-solar-system")
        let replaced = text
            .replacingOccurrences(of: "\"status\": \"active\"", with: "\"status\": \"brand_new\"")
            .replacingOccurrences(of: "\"pauseReason\": null", with: "\"pauseReason\": \"new_pause\"")
            .replacingOccurrences(of: "\"phase\": \"foundImproving\"", with: "\"phase\": \"brandNew\"")
        #expect(replaced != text)

        let system = try MobileContractDecoder.make()
            .decode(ServerSolarSystem.self, from: Data(replaced.utf8))

        #expect(system.presentation.phase == .unknown)
        #expect(system.onboarding?.status == .unknown)
        #expect(system.onboarding?.pauseReason == .unknown)
    }

    @Test("Watching continues while the phase is loading or waiting, even with no onboarding row")
    func needsWatchingCoversStartingSoon() throws {
        let text = try fixtureText("server-solar-system")
        func presentation(phase: String, active: Bool) throws -> ServerSolarPresentation {
            let edited = text
                .replacingOccurrences(of: "\"phase\": \"foundImproving\"", with: "\"phase\": \"\(phase)\"")
                .replacingOccurrences(of: "\"isOnboardingActive\": true", with: "\"isOnboardingActive\": \(active)")
            return try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: Data(edited.utf8)).presentation
        }
        #expect(try presentation(phase: "waiting", active: false).needsWatching)
        #expect(try presentation(phase: "loading", active: false).needsWatching)
        #expect(try presentation(phase: "foundFinal", active: false).needsWatching == false)
        #expect(try presentation(phase: "foundFinal", active: true).needsWatching)
    }
}
