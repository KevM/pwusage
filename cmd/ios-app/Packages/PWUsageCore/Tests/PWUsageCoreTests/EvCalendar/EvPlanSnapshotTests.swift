import Foundation
@testable import PWUsageCore
import Testing

@Suite("EV plan snapshot")
struct EvPlanSnapshotTests {
    private func makeSnapshot(
        _ vehicles: [EvVehicleChargePlan], timeZone: String = "UTC",
        savedAt: String = "2026-12-10T11:00:00Z", trips: [EvSavedTrip] = [], detected: Bool = false
    ) -> EvPlanSnapshot {
        EvPlanSnapshot(
            forecast: EvFixtures.forecast(timeZone: timeZone, vehicles: vehicles, withDetectedCharge: detected),
            trips: trips, savedAt: EvFixtures.date(savedAt)
        )
    }

    @Test("usable while the charge window has not ended, not at or after the end")
    func chargeWindow() {
        let snapshot = makeSnapshot([EvFixtures.plan(jobID: "car-1", chargeEndAt: "2026-12-10T20:00:00Z")])
        #expect(snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-10T19:59:59Z")))
        #expect(!snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-10T20:00:00Z")))
        #expect(!snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-10T20:00:01Z")))
    }

    @Test("a charge window rules even when saved on an earlier day")
    func chargeWindowAcrossDays() {
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: "2026-12-11T20:00:00Z")
        let snapshot = makeSnapshot([plan], savedAt: "2026-12-09T11:00:00Z")
        #expect(snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-10T12:00:00Z")))
    }

    @Test("not usable for a car that has no plan in the forecast")
    func otherCar() {
        let snapshot = makeSnapshot([EvFixtures.plan(jobID: "car-2", chargeEndAt: "2026-12-10T20:00:00Z")])
        #expect(!snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-10T12:00:00Z")))
    }

    @Test("without a charge, usable only on the same calendar day in the forecast's zone")
    func noChargeSameDay() {
        // 2026-12-10 23:59 and 2026-12-11 00:01 in Los Angeles (UTC-8).
        let saved = "2026-12-10T20:00:00-08:00"
        let plan = EvFixtures.plan(jobID: "car-1", status: "covered")
        let snapshot = makeSnapshot([plan], timeZone: "America/Los_Angeles", savedAt: saved)
        #expect(snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-10T23:59:00-08:00")))
        #expect(!snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-11T00:01:00-08:00")))
        // The same UTC instants fall on the 11th in UTC, so the zone really is used.
        #expect(snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-10T08:30:00-08:00")))
    }

    @Test("an unknown time zone is not usable without a charge")
    func badZone() {
        let plan = EvFixtures.plan(jobID: "car-1", status: "covered")
        let snapshot = makeSnapshot([plan], timeZone: "Not/AZone")
        #expect(!snapshot.isUsable(for: "car-1", now: EvFixtures.date("2026-12-10T12:00:00Z")))
    }

    @Test("detectedCharge is dropped whatever forecast is passed in")
    func noDetectedCharge() {
        let snapshot = makeSnapshot([EvFixtures.plan(jobID: "car-1", status: "covered")], detected: true)
        #expect(snapshot.forecast.detectedCharge == nil)
    }

    @Test("round trip keeps the plan")
    func roundTrip() throws {
        let trips = [EvSavedTrip(EvFixtures.trip("a", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z"))]
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: "2026-12-10T20:00:00Z")
        let snapshot = makeSnapshot([plan], trips: trips, detected: true)
        let data = try JSONEncoder().encode(snapshot)
        let back = try JSONDecoder().decode(EvPlanSnapshot.self, from: data)
        #expect(back == snapshot)
        #expect(back.forecast.vehicles.first?.charge1?.endAt == "2026-12-10T20:00:00Z")
        #expect(back.trips == trips)
    }

    @Test("encoded JSON never carries distances, kWh per trip, coordinates or a detected charge")
    func noSensitiveKeys() throws {
        let trips = [EvSavedTrip(EvFixtures.trip("a", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z"))]
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: "2026-12-10T20:00:00Z")
        let snapshot = makeSnapshot([plan], trips: trips, detected: true)
        let json = try #require(String(data: JSONEncoder().encode(snapshot), encoding: .utf8))
        for key in ["distanceMiles", "estimatedWallKwh", "latitude", "longitude", "detectedCharge", "home", "stops"] {
            #expect(!json.contains("\"\(key)\""), "\(key)")
        }
        // Walk every nested key: nothing may name a distance, mile, coordinate or per-trip kWh.
        let object = try JSONSerialization.jsonObject(with: Data(json.utf8))
        var keys = Set<String>()
        func collect(_ value: Any) {
            if let dict = value as? [String: Any] {
                for (key, child) in dict {
                    keys.insert(key)
                    collect(child)
                }
            } else if let array = value as? [Any] {
                array.forEach(collect)
            }
        }
        collect(object)
        // `maxRoundTripMiles` is the owner's own calendar setting, not a trip- or place-derived distance.
        let banned = keys.subtracting(["maxRoundTripMiles"]).filter { key in
            let name = key.lowercased()
            return name.contains("distance") || name.contains("mile") || name.contains("latitude")
                || name.contains("longitude") || name.contains("coordinate")
                || name == "estimatedwallkwh" || name == "addedwallkwh"
        }
        #expect(banned.isEmpty, "\(banned.sorted())")
    }

    @Test("saved trips hold only the allowed fields")
    func savedTripFields() throws {
        let source = EvFixtures.trip(
            "a", job: "car-1", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z",
            skip: "location_not_found", chained: true
        )
        let trip = EvSavedTrip(source)
        let object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(trip)) as? [String: Any])
        let expected: Set<String> = [
            "stableKey", "vehicleJobID", "date", "startAt", "endAt", "title",
            "excluded", "chainedFromPrevious", "skipReason"
        ]
        #expect(Set(object.keys) == expected)
        #expect(trip.stableKey == "a:car-1")
        #expect(trip.id == "a:car-1")
        #expect(trip.title == "Trip a")
    }

    @Test("stableKey rule is shared with EvTripForecast")
    func stableKey() {
        let trip = EvFixtures.trip("h1", job: "car-9", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z")
        #expect(trip.stableKey == "h1:car-9")
    }
}
