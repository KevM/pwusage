import Foundation
@testable import PWUsageCore
import Testing

@Suite("Site Today Refresh Response")
struct SiteTodayRefreshResponseTests {
    @Test("Decodes a changed response with a full day record and ETag")
    func decodesChangedResponse() throws {
        let solar = Array(repeating: "100", count: 288).joined(separator: ",")
        let nulls = Array(repeating: "null", count: 288).joined(separator: ",")
        let json = """
        {
          "version": 1,
          "timeZone": "America/Chicago",
          "status": "changed",
          "unchanged": false,
          "day": {
            "day": "2026-10-14",
            "dayStart": "2026-10-14T05:00:00Z",
            "status": "open",
            "final": false,
            "fetchedAt": "2026-10-14T15:00:00Z",
            "solarWh": [\(solar)],
            "loadWh": [\(nulls)],
            "gridWh": [\(nulls)],
            "batteryWh": [\(nulls)],
            "batterySoc": [\(nulls)]
          },
          "etag": "\\"day-etag-1\\""
        }
        """

        let response = try MobileContractDecoder.make().decode(
            SiteTodayRefreshResponse.self,
            from: Data(json.utf8)
        )
        #expect(response.timeZone == TimeZone(identifier: "America/Chicago"))
        #expect(response.status == .changed)
        #expect(!response.unchanged)
        #expect(response.etag == "\"day-etag-1\"")
        let day = try #require(response.day)
        #expect(day.day == "2026-10-14")
        #expect(day.status == .open)
        #expect(day.solarWh.count == 288)
    }

    @Test("Decodes an unchanged 200 response with nil day and preserved ETag")
    func decodesUnchangedResponse() throws {
        let json = """
        {
          "version": 1,
          "timeZone": "America/Chicago",
          "status": "current",
          "unchanged": true,
          "day": null,
          "etag": "\\"day-etag-1\\""
        }
        """
        let response = try MobileContractDecoder.make().decode(
            SiteTodayRefreshResponse.self,
            from: Data(json.utf8)
        )
        #expect(response.timeZone == TimeZone(identifier: "America/Chicago"))
        #expect(response.status == .current)
        #expect(response.unchanged)
        #expect(response.day == nil)
        #expect(response.etag == "\"day-etag-1\"")
    }

    @Test("Decodes nil day and nil etag for awaiting-data response")
    func decodesEmptyDayResponse() throws {
        let json = """
        {
          "version": 1,
          "timeZone": "UTC",
          "status": "awaiting-data",
          "day": null,
          "etag": null
        }
        """
        let response = try MobileContractDecoder.make().decode(
            SiteTodayRefreshResponse.self,
            from: Data(json.utf8)
        )
        #expect(response.timeZone == TimeZone(identifier: "UTC"))
        #expect(response.status == .awaitingData)
        #expect(response.day == nil)
        #expect(response.etag == nil)
    }

    @Test("Rejects unsupported version, invalid timezone, and mismatched DST slot count")
    func rejectsInvalidPayloads() {
        let wrongVersion = Data("""
        {"version":2,"timeZone":"UTC","status":"current","day":null,"etag":null}
        """.utf8)
        #expect(throws: DecodingError.self) {
            try MobileContractDecoder.make().decode(SiteTodayRefreshResponse.self, from: wrongVersion)
        }

        let badZone = Data("""
        {"version":1,"timeZone":"Not/A_Zone","status":"current","day":null,"etag":null}
        """.utf8)
        #expect(throws: DecodingError.self) {
            try MobileContractDecoder.make().decode(SiteTodayRefreshResponse.self, from: badZone)
        }

        // America/Chicago 2026-11-01 is a 25-hour fall-back day (300 slots), not 288.
        let wrongSlots = Array(repeating: "0", count: 288).joined(separator: ",")
        let badDaySlots = Data("""
        {
          "version": 1,
          "timeZone": "America/Chicago",
          "status": "current",
          "day": {
            "day": "2026-11-01",
            "dayStart": "2026-11-01T05:00:00Z",
            "status": "open",
            "solarWh": [\(wrongSlots)],
            "loadWh": [\(wrongSlots)],
            "gridWh": [\(wrongSlots)],
            "batteryWh": [\(wrongSlots)],
            "batterySoc": [\(wrongSlots)]
          },
          "etag": null
        }
        """.utf8)
        #expect(throws: DecodingError.self) {
            try MobileContractDecoder.make().decode(SiteTodayRefreshResponse.self, from: badDaySlots)
        }
    }

    @Test("Encodes automatic, force, checkOnly, and knownEtag refresh requests cleanly")
    func encodesRequests() throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let autoJSON = try String(data: encoder.encode(SiteTodayRefreshRequest.automatic), encoding: .utf8)
        let forceJSON = try String(data: encoder.encode(SiteTodayRefreshRequest.force), encoding: .utf8)
        let checkJSON = try String(data: encoder.encode(SiteTodayRefreshRequest.checkOnly), encoding: .utf8)
        let withEtagJSON = try String(
            data: encoder.encode(SiteTodayRefreshRequest.force(knownEtag: "\"etag-1\"")),
            encoding: .utf8
        )

        #expect(autoJSON == "{}")
        #expect(forceJSON == #"{"force":true}"#)
        #expect(checkJSON == #"{"checkOnly":true}"#)
        #expect(withEtagJSON == #"{"force":true,"knownEtag":"\"etag-1\""}"#)
    }

    @Test("SiteDayRecord round-trips via Codable for both open and missing days")
    func siteDayRecordRoundTrips() throws {
        let dayStart = Date(timeIntervalSince1970: 1_792_000_000)
        let open = SiteDayRecord(
            day: "2026-10-14",
            dayStart: dayStart,
            status: .open,
            final: false,
            fetchedAt: dayStart.addingTimeInterval(3600),
            totals: DayEnergyTotals(
                solarWh: 500, loadWh: 300, importWh: 100, exportWh: 50, chargeWh: 20, dischargeWh: 0
            ),
            solarWh: [500, nil],
            loadWh: [300, nil],
            gridWh: [50, nil],
            batteryWh: [20, nil],
            batterySoc: [80, nil]
        )
        let missing = SiteDayRecord(
            day: "2026-10-15",
            dayStart: dayStart.addingTimeInterval(86_400),
            status: .missing,
            fetchedAt: nil,
            solarWh: []
        )

        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let decoder = MobileContractDecoder.make()

        let decodedOpen = try decoder.decode(SiteDayRecord.self, from: encoder.encode(open))
        let decodedMissing = try decoder.decode(SiteDayRecord.self, from: encoder.encode(missing))
        #expect(decodedOpen == open)
        #expect(decodedMissing == missing)
    }
}
