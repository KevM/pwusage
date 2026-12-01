import Foundation
@testable import PWUsageCore
import Testing

@Suite("Site day year files")
struct SiteDayYearFilesTests {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try MobileContractDecoder.make().decode(type, from: Data(json.utf8))
    }

    private let manifest = """
    {"version":1,"timeZone":"America/Chicago","historyStart":"2023-11-28",
     "expiresAt":"2026-11-30T18:05:00.000Z",
     "years":[{"year":2024,"version":"abc","sha256":"\(String(repeating: "f", count: 64))","bytes":1234,"days":366,
               "url":"https://acct.r2.cloudflarestorage.com/b/2024.json.gz?X-Amz-Expires=300"}]}
    """

    @Test("Decodes the manifest")
    func decodesManifest() throws {
        let decoded = try decode(SiteDayYearFilesManifest.self, manifest)
        #expect(decoded.timeZone.identifier == "America/Chicago")
        #expect(decoded.historyStart == "2023-11-28")
        #expect(decoded.expiresAt == Date(timeIntervalSince1970: 1_796_061_900))
        #expect(decoded.years.map(\.year) == [2024])
        #expect(decoded.years.first?.version == "abc")
        #expect(decoded.years.first?.bytes == 1234)
        #expect(decoded.years.first?.days == 366)
        #expect(decoded.years.first?.url.host == "acct.r2.cloudflarestorage.com")
    }

    @Test("Rejects another manifest version")
    func rejectsVersion() {
        #expect(throws: DecodingError.self) {
            let body = manifest.replacingOccurrences(of: "\"version\":1", with: "\"version\":2")
            return try decode(SiteDayYearFilesManifest.self, body)
        }
    }

    @Test("Rejects an entry whose link is not https")
    func rejectsInsecureLink() {
        #expect(throws: DecodingError.self) {
            try decode(SiteDayYearFilesManifest.self, manifest.replacingOccurrences(of: "https://", with: "http://"))
        }
    }

    private func day(_ date: String, start: String, status: String = "empty") -> String {
        let slots = "[" + Array(repeating: "null", count: 288).joined(separator: ",") + "]"
        return """
        {"day":"\(date)","dayStart":"\(start)","status":"\(status)","final":true,"fetchedAt":null,
         "solarWh":\(slots),"loadWh":\(slots),"gridWh":\(slots),"batteryWh":\(slots),"batterySoc":\(slots)}
        """
    }

    @Test("Decodes a year file of stored days")
    func decodesYearFile() throws {
        let json = #"{"version":1,"timeZone":"America/Chicago","year":2025,"days":["#
            + day("2025-01-01", start: "2025-01-01T06:00:00.000Z") + "]}"
        let file = try decode(SiteDayYearFile.self, json)
        #expect(file.year == 2025)
        #expect(file.days.map(\.day) == ["2025-01-01"])
    }

    @Test("Rejects a year file holding a day of another year")
    func rejectsForeignDay() {
        let json = #"{"version":1,"timeZone":"America/Chicago","year":2025,"days":["#
            + day("2024-12-31", start: "2024-12-31T06:00:00.000Z") + "]}"
        #expect(throws: DecodingError.self) { try decode(SiteDayYearFile.self, json) }
    }

    @Test("Rejects a year file with a missing day")
    func rejectsMissingDay() {
        let json = #"{"version":1,"timeZone":"America/Chicago","year":2025,"days":["#
            + day("2025-01-01", start: "2025-01-01T06:00:00.000Z", status: "missing") + "]}"
        #expect(throws: DecodingError.self) { try decode(SiteDayYearFile.self, json) }
    }
}
