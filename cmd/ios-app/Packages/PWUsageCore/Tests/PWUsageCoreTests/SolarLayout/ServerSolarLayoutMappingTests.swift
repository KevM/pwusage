import Foundation
@testable import PWUsageCore
import Testing

@Suite("Server solar layout mapping")
struct ServerSolarLayoutMappingTests {
    private let calendar = Calendar(identifier: .gregorian)

    private func fixtureRow() throws -> ServerSolarLayoutRow {
        let url = try #require(Bundle.module.url(
            forResource: "server-solar-system",
            withExtension: "json",
            subdirectory: "Fixtures"
        ))
        let system = try MobileContractDecoder.make()
            .decode(ServerSolarSystem.self, from: Data(contentsOf: url))
        return try #require(system.solarLayout)
    }

    private func calendar(_ identifier: String) throws -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: identifier))
        return calendar
    }

    private func face(count: Int = 4, watts: Double = 400) -> ManualSolarFace {
        ManualSolarFace(panelCount: count, panelWatts: watts, azimuthDegrees: 180, tiltDegrees: 20)
    }

    private func layout(systems: Int = 1, faces: Int = 1) -> ManualSolarLayout {
        ManualSolarLayout(systems: (0 ..< systems).map { _ in
            ManualSolarSystem(label: "Main", inverterAcKw: 7.6, faces: (0 ..< faces).map { _ in face() })
        })
    }

    @Test("The fixture row maps to a record with location, result, manual layout and dates")
    func mapsFixtureRowToRecord() throws {
        let row = try fixtureRow()
        let record = SolarLayoutRecord(server: row, siteID: "site", calendar: calendar)

        #expect(record.location == SolarHomeLocation(latitude: 37.77, longitude: -122.42, source: .device))
        #expect(record.resultLocation == record.location)
        #expect(record.locationSetAt == row.locationSetAt)
        #expect(record.result == row.result)
        #expect(record.detectorVersion == SolarLayoutDetector.version)
        #expect(record.detectedAt == row.detectedAt)
        #expect(record.attemptedAt == row.attemptedAt)
        #expect(record.manualSetAt == row.manualSetAt)

        let system = try #require(record.manualLayout?.systems.first)
        #expect(system.label == "Main")
        #expect(system.inverterAcKw == 7.6)
        #expect(system.faces.count == 2)
        let parts = calendar.dateComponents([.year, .month, .day], from: try #require(system.installDate))
        #expect(parts.year == 2023 && parts.month == 7 && parts.day == 1)

        guard case let .enabled(_, layout, reason) = record.response(historyEnabled: true) else {
            Issue.record("Expected an enabled response")
            return
        }
        #expect(layout != nil)
        #expect(reason == nil)
    }

    @Test("A row without coordinates has no location")
    func missingLocationGivesNilLocation() throws {
        let data = try JSONSerialization.data(withJSONObject: [
            "latitude": NSNull(), "longitude": NSNull(), "locationSource": NSNull(),
            "resultLatitude": 37.0, "revealOwed": false
        ])
        let row = try MobileContractDecoder.make().decode(ServerSolarLayoutRow.self, from: data)
        let record = SolarLayoutRecord(server: row, siteID: "site", calendar: calendar)

        #expect(record.location == nil)
        #expect(record.resultLocation == nil)
        #expect(record.manualLayout == nil)
    }

    @Test("Server ids that parse as UUIDs are kept")
    func keepsServerIds() throws {
        let record = try SolarLayoutRecord(server: fixtureRow(), siteID: "site", calendar: calendar)
        let system = try #require(record.manualLayout?.systems.first)

        #expect(system.id == UUID(uuidString: "8d1a6f52-0b3c-4e7d-a9f1-2c4b6d8e0a13"))
        #expect(system.faces[0].id == UUID(uuidString: "c7e5a1b9-4d2f-4863-b0a7-9e1f3c5d7b24"))
    }

    @Test("A missing id derives a stable UUID from the site, position and content")
    func derivesStableIdForMissingId() throws {
        func secondFaceID(site: String, row: ServerSolarLayoutRow) -> UUID? {
            SolarLayoutRecord(server: row, siteID: site, calendar: calendar)
                .manualLayout?.systems.first?.faces[1].id
        }
        let row = try fixtureRow()
        let first = try #require(secondFaceID(site: "site", row: row))

        #expect(first == secondFaceID(site: "site", row: row))
        #expect(first != secondFaceID(site: "other", row: row))
        #expect(first.uuidString.dropFirst(14).first == "5")

        let manual = try #require(row.manualLayout)
        let main = try #require(manual.systems.first)
        let changedFace = ServerManualFace(
            id: nil, label: nil, panelCount: 7, panelWatts: 400, azimuthDegrees: nil, tiltDegrees: nil
        )
        let changedSystem = ServerManualSystem(
            id: main.id, label: main.label, installMonth: main.installMonth, installYear: main.installYear,
            inverterAcKw: main.inverterAcKw, faces: [main.faces[0], changedFace]
        )
        let changed = ManualSolarLayout(
            server: ServerManualLayout(systems: [changedSystem]), siteID: "site", calendar: calendar
        )
        #expect(changed.systems[0].faces[1].id != first)
    }

    @Test("A system without an id derives its id from its content too", arguments: ["site", "other"])
    func derivesStableSystemId(site: String) {
        func system(watts: Double) -> ServerManualLayout {
            ServerManualLayout(systems: [ServerManualSystem(
                id: nil, label: "A", installMonth: nil, installYear: nil, inverterAcKw: nil,
                faces: [ServerManualFace(
                    id: nil, label: nil, panelCount: 2, panelWatts: watts, azimuthDegrees: nil, tiltDegrees: nil
                )]
            )])
        }
        let original = ManualSolarLayout(server: system(watts: 300), siteID: site, calendar: calendar)
        let again = ManualSolarLayout(server: system(watts: 300), siteID: site, calendar: calendar)
        let changed = ManualSolarLayout(server: system(watts: 310), siteID: site, calendar: calendar)

        #expect(original.systems[0].id == again.systems[0].id)
        #expect(original.systems[0].id != changed.systems[0].id)
    }

    @Test("An install month survives a round trip", arguments: ["America/Los_Angeles", "Pacific/Auckland"])
    func installMonthRoundTrips(zone: String) throws {
        let calendar = try calendar(zone)
        let server = ServerManualLayout(systems: [ServerManualSystem(
            id: nil, label: nil, installMonth: 7, installYear: 2023, inverterAcKw: nil, faces: []
        )])

        let manual = ManualSolarLayout(server: server, siteID: "site", calendar: calendar)
        #expect(manual.systems[0].installDate != nil)
        let back = ServerManualLayout(manual, calendar: calendar)

        #expect(back.systems[0].installMonth == 7)
        #expect(back.systems[0].installYear == 2023)
        #expect(back.systems[0].id == manual.systems[0].id.uuidString.lowercased())
    }

    @Test("A month without a year has no install date")
    func partialInstallDateIsNil() {
        let server = ServerManualLayout(systems: [ServerManualSystem(
            id: nil, label: nil, installMonth: 7, installYear: nil, inverterAcKw: nil, faces: []
        )])
        #expect(ManualSolarLayout(server: server, siteID: "s", calendar: calendar).systems[0].installDate == nil)
    }

    @Test("serverLimitIssue mirrors the server's manual layout limits")
    func serverLimitIssueTable() {
        func issue(_ edit: (inout ManualSolarLayout) -> Void) -> String? {
            var value = layout()
            edit(&value)
            return value.serverLimitIssue
        }
        let longLabel = String(repeating: "a", count: 81)

        #expect(layout().serverLimitIssue == nil)
        #expect(layout(systems: 10).serverLimitIssue == nil)
        #expect(layout(systems: 11).serverLimitIssue == "Add at most 10 systems.")
        #expect(ManualSolarLayout(systems: []).serverLimitIssue != nil)
        #expect(layout(faces: 20).serverLimitIssue == nil)
        #expect(layout(faces: 21).serverLimitIssue != nil)
        #expect(issue { $0.systems[0].faces = [] } != nil)
        #expect(issue { $0.systems[0].label = String(repeating: "a", count: 80) } == nil)
        #expect(issue { $0.systems[0].label = " " + String(repeating: "a", count: 80) + " " } == nil)
        #expect(issue { $0.systems[0].label = longLabel } != nil)
        #expect(issue { $0.systems[0].faces[0].label = longLabel } != nil)
        #expect(issue { $0.systems[0].faces[0].panelCount = 0 } != nil)
        #expect(issue { $0.systems[0].faces[0].panelCount = 10_001 } != nil)
        #expect(issue { $0.systems[0].faces[0].panelWatts = 0 } != nil)
        #expect(issue { $0.systems[0].faces[0].panelWatts = 5_001 } != nil)
        #expect(issue { $0.systems[0].inverterAcKw = 500 } == nil)
        #expect(issue { $0.systems[0].inverterAcKw = 501 } != nil)
        #expect(issue { $0.systems[0].inverterAcKw = 0 } != nil)
        #expect(issue { $0.systems[0].faces[0].tiltDegrees = 90 } == nil)
        #expect(issue { $0.systems[0].faces[0].tiltDegrees = 91 } != nil)
        #expect(issue { $0.systems[0].faces[0].azimuthDegrees = 361 } != nil)
        #expect(issue { $0.systems[0].faces[0].azimuthDegrees = -1 } != nil)
        #expect(issue { $0.systems[0].installDate = Date(timeIntervalSince1970: 0) } != nil)
    }
}
