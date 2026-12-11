@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Smart Shift trip map state")
struct SmartShiftTripMapStateTests {
    private let overview = EvMapRegion(
        center: EvLatLng(latitude: 37.3, longitude: -122.0), latitudeDelta: 0.2, longitudeDelta: 0.3)
    private let picked = EvMapRegion(
        center: EvLatLng(latitude: 37.4, longitude: -122.1), latitudeDelta: 0.05, longitudeDelta: 0.06)
    private let narrow = SmartShiftTripMapLayout.overlaid(inset: 220)

    @Test("The first fit moves the camera, without animation, and shows the map")
    func firstFit() {
        var state = SmartShiftTripMapState()
        #expect(!state.hasFit)
        let step = state.nextFit(region: overview, layout: narrow, cameraMovedByUser: false)
        #expect(step == SmartShiftTripFitStep(region: overview, animated: false))
        #expect(state.hasFit)
    }

    @Test("Nothing changed means no fit, so an owner's drag is left alone")
    func unchangedDoesNotRefit() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: .wide, cameraMovedByUser: false)
        #expect(state.nextFit(region: overview, layout: .wide, cameraMovedByUser: true) == nil)
        #expect(state.nextFit(region: overview, layout: .wide, cameraMovedByUser: true) == nil)
    }

    @Test("A different region (a trip picked) fits again with animation")
    func newRegionAnimates() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: narrow, cameraMovedByUser: false)
        #expect(state.nextFit(region: picked, layout: narrow, cameraMovedByUser: false)
            == SmartShiftTripFitStep(region: picked, animated: true))
    }

    @Test("A change of layout fits again, because the one-column fit is inset by the list and the wide one isn't")
    func layoutChangeRefits() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: narrow, cameraMovedByUser: false)
        #expect(state.nextFit(region: overview, layout: .wide, cameraMovedByUser: false)
            == SmartShiftTripFitStep(region: overview, animated: false))
        #expect(state.nextFit(region: overview, layout: .wide, cameraMovedByUser: true) == nil)
        #expect(state.nextFit(region: overview, layout: narrow, cameraMovedByUser: false)
            == SmartShiftTripFitStep(region: overview, animated: false))
    }

    @Test("The list growing at larger text changes the inset and fits again")
    func insetChangeRefits() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: .overlaid(inset: 220), cameraMovedByUser: false)
        #expect(state.nextFit(region: overview, layout: .overlaid(inset: 300), cameraMovedByUser: false) != nil)
    }

    @Test("No region leaves the camera alone")
    func noRegion() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: narrow, cameraMovedByUser: false)
        #expect(state.nextFit(region: nil, layout: narrow, cameraMovedByUser: false) == nil)
    }

    @Test("The pick survives a change of width")
    func selectionSurvivesLayoutChange() {
        var state = SmartShiftTripMapState()
        state.selection.tap("a:car")
        _ = state.nextFit(region: picked, layout: narrow, cameraMovedByUser: false)
        _ = state.nextFit(region: picked, layout: .wide, cameraMovedByUser: false)
        _ = state.nextFit(region: picked, layout: narrow, cameraMovedByUser: false)
        #expect(state.selection.tripKey == "a:car")
    }

    @Test("Another job starts over: no pick, no fit, so the map is out of sight until it is fitted")
    func resetOnJobChange() {
        var state = SmartShiftTripMapState()
        state.selection.tap("a:car")
        _ = state.nextFit(region: picked, layout: narrow, cameraMovedByUser: false)
        state.reset()
        #expect(state.selection.tripKey == nil)
        #expect(!state.hasFit)
        #expect(state.nextFit(region: overview, layout: narrow, cameraMovedByUser: false)
            == SmartShiftTripFitStep(region: overview, animated: false))
    }

    @Test("A reset after a fit always leads to a new fit, even for the same region and layout")
    func resetThenSameFit() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: narrow, cameraMovedByUser: false)
        state.reset()
        #expect(!state.hasFit)
        #expect(state.nextFit(region: overview, layout: narrow, cameraMovedByUser: false) != nil)
        #expect(state.hasFit)
    }

    @Test("After a drag, a trip with no stop leaves the map, and letting go of it returns to the overview")
    func deselectingAfterADragReturnsToTheOverview() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: .wide, cameraMovedByUser: false)
        state.selection.tap("nostop:car")
        // The picked trip has no stop: no region, and the map stays where the person left it.
        #expect(state.nextFit(region: nil, layout: .wide, cameraMovedByUser: true) == nil)
        state.selection.tap("nostop:car")
        #expect(state.nextFit(region: overview, layout: .wide, cameraMovedByUser: true)
            == SmartShiftTripFitStep(region: overview, animated: true))
    }

    @Test("Without a drag, a pick that changes nothing doesn't move the map")
    func selectionChangeWithoutADragIsQuiet() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: .wide, cameraMovedByUser: false)
        state.selection.tap("nostop:car")
        #expect(state.nextFit(region: nil, layout: .wide, cameraMovedByUser: false) == nil)
        state.selection.tap("nostop:car")
        #expect(state.nextFit(region: overview, layout: .wide, cameraMovedByUser: false) == nil)
    }

    @Test("A resize that changes only the inset leaves a map the person moved, and remembers the new layout")
    func resizeKeepsADraggedCamera() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: .overlaid(inset: 220), cameraMovedByUser: false)
        #expect(state.nextFit(
            region: overview, layout: .overlaid(inset: 300), cameraMovedByUser: true,
            keepsDraggedCamera: true) == nil)
        // Recorded: the same layout again moves nothing, moved or not.
        #expect(state.nextFit(
            region: overview, layout: .overlaid(inset: 300), cameraMovedByUser: false,
            keepsDraggedCamera: true) == nil)
        // A map that hasn't been moved is still refitted to the new layout.
        #expect(state.nextFit(
            region: overview, layout: .overlaid(inset: 400), cameraMovedByUser: false,
            keepsDraggedCamera: true) != nil)
    }

    @Test("A moved map is still refitted for a new region or a new pick, and a map that can't be dragged for a layout")
    func resizeStillFitsWhenSomethingElseChanged() {
        var state = SmartShiftTripMapState()
        _ = state.nextFit(region: overview, layout: .overlaid(inset: 220), cameraMovedByUser: false)
        #expect(state.nextFit(
            region: picked, layout: .overlaid(inset: 300), cameraMovedByUser: true,
            keepsDraggedCamera: true) != nil)
        // The page's one-column map can't be dragged: a flag left over from the wide map is stale, so it refits.
        #expect(state.nextFit(region: picked, layout: .overlaid(inset: 220), cameraMovedByUser: true) != nil)
        #expect(state.nextFit(region: picked, layout: .wide, cameraMovedByUser: true) != nil)
    }
}
