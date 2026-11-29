import Foundation
@testable import PWUsageCore
import Testing

@Suite("Solar setup upload body")
struct SolarSetupUploadTests {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .current
        return calendar
    }

    private let device = SolarHomeLocation(latitude: 37.77, longitude: -122.42, source: .device)
    private let estimated = SolarHomeLocation(latitude: 37.0, longitude: -122.0, source: .estimated)
    private let detectedAt = Date(timeIntervalSince1970: 1_800_000_000.25)

    private func detected() -> DetectedSolarLayout {
        DetectedSolarLayout(
            status: .detected, confidence: "high", reasons: [], planes: [], acClipKw: nil,
            historyDays: 90, clearDays: 30, firstDay: nil, lastDay: nil
        )
    }

    private func manual(systems: Int = 1) -> ManualSolarLayout {
        ManualSolarLayout(systems: (0 ..< systems).map { index in
            ManualSolarSystem(
                label: "System \(index)", installDate: Date(timeIntervalSince1970: 1_680_000_000),
                inverterAcKw: 7.6,
                faces: [ManualSolarFace(panelCount: 10, panelWatts: 400, azimuthDegrees: 180, tiltDegrees: 20)]
            )
        })
    }

    private func fullRecord() -> SolarLayoutRecord {
        SolarLayoutRecord(
            location: device, locationSetAt: Date(timeIntervalSince1970: 100),
            result: detected(), detectedAt: detectedAt, attemptedAt: detectedAt,
            detectorVersion: SolarLayoutDetector.version, resultLocation: device,
            manualLayout: manual(), manualSetAt: Date(timeIntervalSince1970: 200)
        )
    }

    private func jsonObject(_ upload: SolarSetupUpload) throws -> [String: Any] {
        let data = try SolarSetupUpload.makeEncoder().encode(upload)
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test("A missing record uploads nothing")
    func nilRecordIsEmpty() {
        let upload = SolarSetupUpload(record: nil, calendar: calendar)
        #expect(upload.isEmpty)
        #expect(upload.location == nil)
        #expect(upload.manualLayout == nil)
        #expect(upload.result == nil)
    }

    @Test("An empty record uploads nothing")
    func emptyRecordIsEmpty() {
        #expect(SolarSetupUpload(record: SolarLayoutRecord(), calendar: calendar).isEmpty)
    }

    @Test("An estimated location is never uploaded")
    func skipsEstimatedLocation() {
        let record = SolarLayoutRecord(location: estimated)
        let upload = SolarSetupUpload(record: record, calendar: calendar)
        #expect(upload.location == nil)
        #expect(upload.isEmpty)
    }

    @Test("A device location is uploaded with its source")
    func uploadsDeviceLocation() {
        let upload = SolarSetupUpload(record: SolarLayoutRecord(location: device), calendar: calendar)
        #expect(upload.location == SolarSetupUpload.Location(latitude: 37.77, longitude: -122.42, source: .device))
        #expect(!upload.isEmpty)
    }

    @Test("A local clear, a layout with no systems, is not uploaded")
    func skipsClearedManualLayout() {
        let record = SolarLayoutRecord(location: device, manualLayout: ManualSolarLayout(systems: []))
        let upload = SolarSetupUpload(record: record, calendar: calendar)
        #expect(upload.manualLayout == nil)
    }

    @Test("A manual layout over the server's system limit is sent unchanged")
    func encodesOverLimitManualLayoutUnchanged() throws {
        let record = SolarLayoutRecord(manualLayout: manual(systems: 11))
        let upload = SolarSetupUpload(record: record, calendar: calendar)
        #expect(upload.manualLayout?.systems.count == 11)

        let body = try jsonObject(upload)
        let manualLayout = try #require(body["manualLayout"] as? [String: Any])
        let systems = try #require(manualLayout["systems"] as? [[String: Any]])
        #expect(systems.count == 11)
    }

    @Test("A result without a result location is not uploaded")
    func skipsResultWithoutResultLocation() {
        let record = SolarLayoutRecord(
            result: detected(), detectedAt: detectedAt, detectorVersion: SolarLayoutDetector.version
        )
        let upload = SolarSetupUpload(record: record, calendar: calendar)
        #expect(upload.result == nil)
    }

    @Test("A result without a detection date or version is not uploaded")
    func skipsResultMissingDateOrVersion() {
        let noDate = SolarLayoutRecord(
            result: detected(), detectorVersion: SolarLayoutDetector.version, resultLocation: device
        )
        let noVersion = SolarLayoutRecord(result: detected(), detectedAt: detectedAt, resultLocation: device)
        #expect(SolarSetupUpload(record: noDate, calendar: calendar).result == nil)
        #expect(SolarSetupUpload(record: noVersion, calendar: calendar).result == nil)
    }

    @Test("A complete record encodes the server's field names")
    func encodesServerFieldNames() throws {
        let body = try jsonObject(SolarSetupUpload(record: fullRecord(), calendar: calendar))

        let location = try #require(body["location"] as? [String: Any])
        #expect(location["latitude"] as? Double == 37.77)
        #expect(location["longitude"] as? Double == -122.42)
        #expect(location["source"] as? String == "device")

        let manualLayout = try #require(body["manualLayout"] as? [String: Any])
        let systems = try #require(manualLayout["systems"] as? [[String: Any]])
        #expect(systems[0]["installMonth"] as? Int == 3)
        #expect(systems[0]["installYear"] as? Int == 2023)

        let result = try #require(body["result"] as? [String: Any])
        #expect(result["resultLatitude"] as? Double == 37.77)
        #expect(result["resultLongitude"] as? Double == -122.42)
        #expect(result["resultLocationSource"] as? String == "device")
        #expect(result["detectorVersion"] as? Int == SolarLayoutDetector.version)
        #expect(result["result"] is [String: Any])

        let stamp = try #require(result["detectedAt"] as? String)
        #expect(stamp == "2027-01-15T08:00:00.250Z")
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        #expect(formatter.date(from: stamp) == detectedAt)
    }

    @Test("Nil optionals are omitted rather than sent as null")
    func omitsNilKeys() throws {
        let body = try jsonObject(SolarSetupUpload(record: SolarLayoutRecord(location: device), calendar: calendar))
        #expect(Set(body.keys) == ["location"])
        let location = try #require(body["location"] as? [String: Any])
        #expect(location["latitude"] != nil)
    }
}
