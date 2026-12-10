import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("Fetches and decodes EV calendar forecast")
    func fetchEvCalendarForecast() async throws {
        var seenRequest: URLRequest?
        StubURLProtocol.requestHandler = { request in
            seenRequest = request
            let json = """
            {
              "forecast": {
                "siteId": "site-1",
                "timeZone": "UTC",
                "currencyCode": "USD",
                "hasCalendars": false,
                "subscriptions": [],
                "vehicles": [],
                "billSummary": {
                  "hasPlannedCharges": false,
                  "totalPlannedWallKwh": 0,
                  "totalEstimatedCost": 0,
                  "totalExportCushionKwh": 0,
                  "totalGridKwh": 0,
                  "currencyCode": "USD"
                },
                "generatedAt": "2026-12-07T12:00:00Z"
              }
            }
            """
            return (try Self.fillResponse(request, status: 200), Data(json.utf8))
        }

        let forecast = try await api.fetchEvCalendarForecast(siteID: "site-1", syncIfStale: false)
        let request = try #require(seenRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/api/site/site-1/ev-calendar/forecast")
        #expect(request.url?.query == "sync=0")
        #expect(forecast.siteId == "site-1")
    }

    @Test("Posts confirm detected EV charge payload and returns updated forecast")
    func confirmDetectedEvCharge() async throws {
        var recordedBody: Data?
        StubURLProtocol.requestHandler = { request in
            recordedBody = try Self.bodyData(from: request)
            let json = """
            {
              "forecast": {
                "siteId": "site-1",
                "timeZone": "UTC",
                "currencyCode": "USD",
                "hasCalendars": true,
                "subscriptions": [],
                "vehicles": [],
                "billSummary": {
                  "hasPlannedCharges": false,
                  "totalPlannedWallKwh": 0,
                  "totalEstimatedCost": 0,
                  "totalExportCushionKwh": 0,
                  "totalGridKwh": 0,
                  "currencyCode": "USD"
                },
                "generatedAt": "2026-12-07T12:00:00Z"
              }
            }
            """
            return (try Self.fillResponse(request, status: 200), Data(json.utf8))
        }

        let updated = try await api.confirmDetectedEvCharge(
            siteID: "site-1",
            vehicleJobID: "car-1",
            socPct: 72,
            chargeEndedAt: "2026-12-07T08:00:00Z"
        )
        let body = try #require(recordedBody)
        let sent = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(sent["action"] as? String == "confirm_charge")
        #expect(sent["vehicleJobId"] as? String == "car-1")
        #expect(sent["socPct"] as? Double == 72)
        #expect(updated.hasCalendars)
    }

    @Test("Excludes a trip via PATCH and decodes updated trips list")
    func excludeEvTrip() async throws {
        var seenMethod: String?
        var seenPath: String?
        StubURLProtocol.requestHandler = { request in
            seenMethod = request.httpMethod
            seenPath = request.url?.path
            let json = """
            {
              "trips": [
                {
                  "id": 9,
                  "subscriptionId": "sub-1",
                  "vehicleJobId": "car-1",
                  "eventUidHash": "hash-1",
                  "date": "2026-12-08",
                  "startAt": "2026-12-08T10:00:00Z",
                  "endAt": "2026-12-08T11:00:00Z",
                  "displayTitle": "Errand",
                  "distanceMiles": 12.5,
                  "estimatedWallKwh": 4.2,
                  "chainedFromPrevious": false,
                  "excluded": true,
                  "skipReason": null
                }
              ],
              "forecast": null
            }
            """
            return (try Self.fillResponse(request, status: 200), Data(json.utf8))
        }

        let response = try await api.setEvTripExcluded(siteID: "site-1", tripID: 9, excluded: true)
        #expect(seenMethod == "PATCH")
        #expect(seenPath == "/api/site/site-1/ev-calendar/trips/9")
        #expect(response.trips.first?.excluded == true)
    }
}
