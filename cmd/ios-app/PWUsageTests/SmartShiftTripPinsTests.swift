@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Smart Shift trip pins")
struct SmartShiftTripPinsTests {
    private static let home = EvLatLng(latitude: 37.0, longitude: -122.0)

    private static func stop(_ hash: String, _ latitude: Double, day: String = "2026-12-11") -> EvTransientMapStop {
        EvTransientMapStop(
            eventUidHash: hash, vehicleJobId: "car", date: day, title: hash, latitude: latitude, longitude: -122.0)
    }

    private let gym = Self.stop("gym", 37.1)
    private let store = Self.stop("store", 37.2)
    private let school = Self.stop("school", 37.3, day: "2026-12-12")

    private func layers(
        _ stops: [EvTransientMapStop], focus: Set<String>? = nil, pick: String? = nil
    ) -> SmartShiftTripPins.Layers {
        SmartShiftTripPins.Layers(stops: stops, home: Self.home, focus: focus, pick: pick)
    }

    @Test("With nothing in focus every trip is a pin")
    func everyTripIsAPin() {
        let all = layers([gym, store, school])
        #expect(all.pins == [gym, store, school])
        #expect(all.dots.isEmpty)
        #expect(all.showsHome)
    }

    @Test("A day in focus keeps its own pins and home, and the other days' trips become dots")
    func dayFocus() {
        let day = layers([gym, store, school], focus: [gym.id, store.id])
        #expect(day.pins == [gym, store])
        #expect(day.dots == [school])
        #expect(day.showsHome)
    }

    @Test("A picked trip is drawn on top and every other trip becomes a dot")
    func pickedTrip() {
        let one = layers([gym, store, school], focus: [store.id], pick: store.id)
        #expect(one.picked == store)
        #expect(one.pins.isEmpty)
        #expect(one.dots == [gym, school])
    }

    @Test("No dot sits under a pin at the same place, and a trip at home is home's pin alone")
    func sharedPlaces() {
        let nextGym = Self.stop("gym-again", 37.1, day: "2026-12-13")
        let atHome = Self.stop("at-home", 37.0, day: "2026-12-13")
        let day = layers([gym, nextGym, atHome], focus: [gym.id])
        #expect(day.pins == [gym])
        #expect(day.dots.isEmpty)
        #expect(day.showsHome)
        #expect(!layers([gym, atHome], focus: [atHome.id], pick: atHome.id).showsHome)
    }

    @Test("A focus with no place on the map leaves every trip a pin")
    func focusWithoutAStop() {
        let none = layers([gym, store], focus: ["missing:car"], pick: "missing:car")
        #expect(none.pins == [gym, store])
        #expect(none.dots.isEmpty)
    }
}
