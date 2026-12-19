import Foundation
@testable import PWUsageCore
import Testing

@Suite("EV calendar API contracts")
struct EvCalendarContractsTests {
    @Test("The starter car keeps untagged events when another car joins")
    func starterCarIsDefault() {
        let cars = LoadProfileDefaults.defaultProfiles.filter { $0.kind == .car }
        #expect(cars.count == 1)
        #expect(cars.first?.carSettings?.isDefaultCalendarCar == true)
    }

    @Test("Decodes forecast envelope with charge sessions, daily totals, and detected charge")
    func decodesForecastEnvelope() throws {
        let decoded = try JSONDecoder().decode(EvCalendarForecastEnvelope.self, from: Data(sampleForecastJSON.utf8))
        #expect(decoded.forecast.calendarSummary == nil)
        let updated = sampleForecastJSON.replacingOccurrences(
            of: #""syncStatus": "ok""#, with: #""syncStatus": "ok", "calendarSummary": "1 upcoming trip""#)
        let current = try JSONDecoder().decode(EvCalendarForecastEnvelope.self, from: Data(updated.utf8))
        #expect(current.forecast.calendarSummary == "1 upcoming trip")
        #expect(decoded.forecast.siteId == "site-1")
        #expect(decoded.forecast.subscriptions.first?.urlHost == "calendar.google.com")
        #expect(decoded.forecast.detectedCharge?.addedWallKwh == 18.4)
        #expect(decoded.forecast.vehicles.first?.charge1?.periodName == "Super Off-Peak")
        #expect(decoded.forecast.billSummary.totalExportCushionKwh == 8.0)
    }

    private var sampleForecastJSON: String {
        """
        {
          "forecast": {
            "siteId": "site-1",
            "timeZone": "America/Chicago",
            "currencyCode": "USD",
            "hasCalendars": true,
            "subscriptions": [
              {
                "id": "sub-1",
                "siteId": "site-1",
                "label": "Personal",
                "urlHost": "calendar.google.com",
                "taggedOnly": false,
                "maxRoundTripMiles": 400,
                "lastFetchedAt": "2026-12-07T10:00:00Z",
                "lastParsedAt": "2026-12-07T10:00:00Z",
                "lastStatus": "ok"
              }
            ],
            "lastSyncedAt": "2026-12-07T10:00:00Z",
            "syncStatus": "ok",
            "detectedCharge": {
              "vehicleJobId": "car-1",
              "vehicleName": "Model Y",
              "addedWallKwh": 18.4,
              "estimatedSocPct": 68,
              "chargeEndedAt": "2026-12-07T08:30:00Z",
              "candidates": [
                { "vehicleJobId": "car-1", "vehicleName": "Model Y", "estimatedSocPct": 68 }
              ]
            },
            "vehicles": [
              {
                "vehicleJobId": "car-1",
                "vehicleName": "Model Y",
                "capacityKwh": 75,
                "targetStateOfCharge": 80,
                "comfortFloorPct": 20,
                "estimatedSoc": {
                  "socPct": 45,
                  "source": "manual",
                  "confidence": "anchored",
                  "recordedAt": "2026-12-07T07:00:00Z"
                },
                "status": "charge_planned",
                "mode": "two_charges",
                "avoidedChargeNote": null,
                "total10DayWallKwh": 32.5,
                "coveredDays": 10,
                "dailyTotals": [
                  { "date": "2026-12-08", "totalWallKwh": 14.2, "tripCount": 2 }
                ],
                "charge1": {
                  "startAt": "2026-12-08T01:00:00-06:00",
                  "endAt": "2026-12-08T05:00:00-06:00",
                  "deadlineAt": "2026-12-08T08:00:00-06:00",
                  "wallKwh": 26.2,
                  "fromSocPct": 45,
                  "toSocPct": 80,
                  "periodName": "Super Off-Peak",
                  "estimatedCost": 2.36,
                  "baselineCost": 6.55,
                  "estimatedSavings": 4.19,
                  "usesExportCushion": true,
                  "exportCushionKwh": 8.0,
                  "gridKwh": 18.2,
                  "coveredThroughDate": "2026-12-10"
                },
                "charge2": null
              }
            ],
            "billSummary": {
              "hasPlannedCharges": true,
              "totalPlannedWallKwh": 26.2,
              "totalEstimatedCost": 2.36,
              "totalExportCushionKwh": 8.0,
              "totalGridKwh": 18.2,
              "currencyCode": "USD"
            },
            "generatedAt": "2026-12-07T10:05:00Z"
          }
        }
        """
    }

    @Test("Decodes trips response and transient map stops")
    func decodesTripsAndMapStops() throws {
        let tripsJSON = """
        {
          "trips": [
            {
              "id": 12,
              "subscriptionId": "sub-1",
              "vehicleJobId": "car-1",
              "eventUidHash": "abc123",
              "date": "2026-12-08",
              "startAt": "2026-12-08T09:00:00-06:00",
              "endAt": "2026-12-08T10:00:00-06:00",
              "displayTitle": "Client visit",
              "distanceMiles": 34.6,
              "estimatedWallKwh": 11.4,
              "chainedFromPrevious": false,
              "excluded": false,
              "skipReason": null
            }
          ],
          "ignoredLocations": [
            { "id": 4, "label": "Downtown Gym", "createdAt": "2026-12-06T12:00:00Z" }
          ],
          "home": { "latitude": 30.2672, "longitude": -97.7431 }
        }
        """

        let stopsJSON = """
        {
          "home": { "latitude": 30.2672, "longitude": -97.7431 },
          "stops": [
            {
              "eventUidHash": "abc123",
              "vehicleJobId": "car-1",
              "date": "2026-12-08",
              "title": "Client visit",
              "latitude": 30.4021,
              "longitude": -97.7253
            }
          ]
        }
        """

        let trips = try JSONDecoder().decode(EvCalendarTripsResponse.self, from: Data(tripsJSON.utf8))
        let stops = try JSONDecoder().decode(EvTransientMapStopsResponse.self, from: Data(stopsJSON.utf8))
        #expect(trips.trips.count == 1)
        #expect(trips.trips.first?.distanceMiles == 34.6)
        #expect(trips.ignoredLocations.first?.label == "Downtown Gym")
        #expect(stops.stops.first?.id == "abc123:car-1")
    }
}
