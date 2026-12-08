@testable import PWUsageCore
import Testing

@Suite("Car driving unit conversions and tags")
struct CarDrivingUnitsTests {
    @Test("Round-trips mi/kWh through Wh/mi, km/kWh, and kWh/100km")
    func convertsUnitsRoundTrip() throws {
        let base = 3.5

        let whPerMi = CarDrivingUnits.fromMiPerKwh(base, unit: .whPerMi)
        #expect(abs(whPerMi - 285.71) < 0.2)
        let backFromWh = try #require(CarDrivingUnits.toMiPerKwh(whPerMi, unit: .whPerMi))
        #expect(abs(backFromWh - base) <= 0.02)

        let kmPerKwh = CarDrivingUnits.fromMiPerKwh(base, unit: .kmPerKwh)
        let backFromKm = try #require(CarDrivingUnits.toMiPerKwh(kmPerKwh, unit: .kmPerKwh))
        #expect(abs(backFromKm - base) <= 0.02)

        let kwhPer100 = CarDrivingUnits.fromMiPerKwh(base, unit: .kwhPer100km)
        let backFrom100 = try #require(CarDrivingUnits.toMiPerKwh(kwhPer100, unit: .kwhPer100km))
        #expect(abs(backFrom100 - base) <= 0.02)
    }

    @Test("Rejects efficiency outside 0.5–10 mi/kWh")
    func rejectsOutOfRangeEfficiency() {
        #expect(CarDrivingUnits.toMiPerKwh(0.4, unit: .miPerKwh) == nil)
        #expect(CarDrivingUnits.toMiPerKwh(11.0, unit: .miPerKwh) == nil)
        #expect(CarDrivingUnits.toMiPerKwh(0, unit: .miPerKwh) == nil)
        #expect(CarDrivingUnits.toMiPerKwh(3.3, unit: .miPerKwh) == 3.3)
    }

    @Test("Parses and normalizes hashtag lists")
    func parsesTags() throws {
        let parsed = try #require(CarDrivingUnits.parseTags(from: "#Ioniq5, work_trip #my-car-2 ioniq5"))
        #expect(parsed == ["ioniq5", "work_trip", "my-car-2"])
        #expect(CarDrivingUnits.parseTags(from: "bad tag!") == nil)
        #expect(CarDrivingUnits.parseTags(from: "") == [])
    }
}
