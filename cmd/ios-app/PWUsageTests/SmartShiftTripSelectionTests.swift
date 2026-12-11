@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Smart Shift trip selection")
struct SmartShiftTripSelectionTests {
    private let shown = ["a:car", "b:car", "c:car"]

    @Test("Tapping a trip selects it, a second tap clears it, and another tap moves it")
    func tapSelectsClearsAndMoves() {
        var selection = SmartShiftTripSelection()
        #expect(selection.tripKey == nil)
        selection.tap("a:car")
        #expect(selection.tripKey == "a:car")
        selection.tap("a:car")
        #expect(selection.tripKey == nil)
        selection.tap("a:car")
        selection.tap("b:car")
        #expect(selection.tripKey == "b:car")
    }

    @Test("The selected trip alone is framed, else every shown trip")
    func framedKeys() {
        var selection = SmartShiftTripSelection()
        #expect(selection.framedKeys(shown: shown) == shown)
        selection.tap("b:car")
        #expect(selection.framedKeys(shown: shown) == ["b:car"])
        #expect(selection.framedKeys(shown: []) == [])
    }

    @Test("A selection that isn't shown frames every shown trip rather than nothing")
    func framedKeysWithAStaleSelection() {
        var selection = SmartShiftTripSelection()
        selection.tap("gone:car")
        #expect(selection.framedKeys(shown: shown) == shown)
    }

    @Test("The pins are offered the pick only while it is among the shown trips")
    func pickForPins() {
        var selection = SmartShiftTripSelection()
        #expect(selection.pick(among: shown) == nil)
        selection.tap("b:car")
        #expect(selection.pick(among: shown) == "b:car")
        // An old pick survives a loading page that kept the page from reconciling; it must not gray every pin.
        #expect(selection.pick(among: ["a:car", "c:car"]) == nil)
        #expect(selection.pick(among: []) == nil)
        #expect(selection.tripKey == "b:car")
    }

    @Test("Reconcile clears a trip that has gone and keeps one that is still shown")
    func reconcile() {
        var selection = SmartShiftTripSelection()
        selection.tap("b:car")
        selection.reconcile(with: shown)
        #expect(selection.tripKey == "b:car")
        selection.reconcile(with: ["a:car", "c:car"])
        #expect(selection.tripKey == nil)
        selection.reconcile(with: [])
        #expect(selection.tripKey == nil)
    }
}

@Suite("Smart Shift trip framing")
struct SmartShiftTripFramingTests {
    private let home = EvLatLng(latitude: 37.0, longitude: -122.0)
    private let shown = ["a:car", "b:car", "c:car"]

    private func stop(_ hash: String, _ latitude: Double, _ longitude: Double) -> EvTransientMapStop {
        EvTransientMapStop(
            eventUidHash: hash, vehicleJobId: "car", date: "2026-12-11", title: hash,
            latitude: latitude, longitude: longitude)
    }

    private var stops: [EvTransientMapStop] {
        [stop("a", 37.1, -122.1), stop("b", 37.4, -121.8), stop("c", 36.9, -122.3), stop("z", 10, 10)]
    }

    @Test("With no selection the region holds home and every shown trip's stop, and no other stop")
    func framesAllShown() throws {
        let region = SmartShiftTripFraming.region(
            selection: SmartShiftTripSelection(), shown: shown, stops: stops, home: home)
        let expected = EvMapFit.region(
            home: home,
            stops: [EvLatLng(latitude: 37.1, longitude: -122.1), EvLatLng(latitude: 37.4, longitude: -121.8),
                    EvLatLng(latitude: 36.9, longitude: -122.3)])
        #expect(region == expected)
    }

    @Test("A selected trip is framed with home")
    func framesSelectedWithHome() {
        var selection = SmartShiftTripSelection()
        selection.tap("b:car")
        let region = SmartShiftTripFraming.region(selection: selection, shown: shown, stops: stops, home: home)
        #expect(region == EvMapFit.region(home: home, stops: [EvLatLng(latitude: 37.4, longitude: -121.8)]))
    }

    @Test("A selected trip with no stop leaves the map where it is")
    func selectedTripWithoutAStopDoesNotMove() {
        var selection = SmartShiftTripSelection()
        selection.tap("c:car")
        let onlyAB = stops.filter { $0.eventUidHash != "c" }
        #expect(SmartShiftTripFraming.region(selection: selection, shown: shown, stops: onlyAB, home: home) == nil)
    }

    @Test("A trip without a stop doesn't stop the others being framed")
    func tripWithoutAStopIsLeftOut() {
        let onlyA = stops.filter { $0.eventUidHash == "a" }
        let region = SmartShiftTripFraming.region(
            selection: SmartShiftTripSelection(), shown: shown, stops: onlyA, home: home)
        #expect(region == EvMapFit.region(home: home, stops: [EvLatLng(latitude: 37.1, longitude: -122.1)]))
    }

    @Test("No stop for any shown trip means no map to frame")
    func noStops() {
        let region = SmartShiftTripFraming.region(
            selection: SmartShiftTripSelection(), shown: shown, stops: [stop("z", 10, 10)], home: home)
        #expect(region == nil)
        #expect(SmartShiftTripFraming.region(
            selection: SmartShiftTripSelection(), shown: shown, stops: [], home: nil) == nil)
    }

    @Test("Pins about 50 m apart or less share a place, farther ones don't")
    func sharedPlace() {
        let place = EvLatLng(latitude: 37.39, longitude: -122.08)
        #expect(SmartShiftTripFraming.sharePlace(place, place))
        #expect(SmartShiftTripFraming.sharePlace(place, EvLatLng(latitude: 37.3902, longitude: -122.0803)))
        #expect(!SmartShiftTripFraming.sharePlace(place, EvLatLng(latitude: 37.40, longitude: -122.08)))
    }

    @Test("Longitude wraps at the 180 degree meridian and shrinks away from the equator")
    func sharedPlaceWrapsAndScales() {
        #expect(SmartShiftTripFraming.sharePlace(
            EvLatLng(latitude: 10, longitude: 179.9998), EvLatLng(latitude: 10, longitude: -179.9998)))
        #expect(!SmartShiftTripFraming.sharePlace(
            EvLatLng(latitude: 10, longitude: 179.9), EvLatLng(latitude: 10, longitude: -179.9)))
        // 0.0008 degrees of longitude is about 44 m at 60 degrees north, but about 89 m at the equator.
        #expect(SmartShiftTripFraming.sharePlace(
            EvLatLng(latitude: 60, longitude: 10), EvLatLng(latitude: 60, longitude: 10.0008)))
        #expect(!SmartShiftTripFraming.sharePlace(
            EvLatLng(latitude: 0, longitude: 10), EvLatLng(latitude: 0, longitude: 10.0008)))
    }
}
