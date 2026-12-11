import MapKit
import PWUsageCore
import SwiftUI

/// How the map is laid out. The fit differs between them: in one column the list covers the lower part, so the
/// fit is inset by the list's height; in two columns it isn't.
enum SmartShiftTripMapLayout: Equatable {
    case overlaid(inset: Int)
    case stacked
    case wide
}

/// Where to send the camera.
struct SmartShiftTripFitStep: Equatable {
    let region: EvMapRegion
    let animated: Bool
}

/// What the owner of the page keeps for the trips and their map. The page rebuilds its trips when the width
/// crosses the two-column line, so the pick and the camera can't live inside them.
struct SmartShiftTripMapState {
    var selection = SmartShiftTripSelection()
    var camera: MapCameraPosition = .automatic
    private var framed: Fit?
    /// The pick last seen by `nextFit`, to notice a change even when it moves nothing.
    private var seenKey: String?

    private struct Fit {
        let region: EvMapRegion
        let layout: SmartShiftTripMapLayout
    }

    /// False until the camera has been sent to a first region; the map stays out of sight until then, so it
    /// never shows its automatic camera.
    var hasFit: Bool { framed != nil }

    /// A different job has its own trips.
    mutating func reset() { self = Self() }

    /// Whether, and where, to move the camera. It moves when the region or the layout has changed since the last
    /// fit, and when the pick changed after the person had moved the map themselves (so letting go of a trip
    /// with no stop brings the overview back). Otherwise it stays, so a redraw never undoes a drag. No region
    /// (the picked trip has no stop) leaves the camera where it is.
    ///
    /// `keepsDraggedCamera` is for a map the person can drag in every layout (the full-screen one): when only the
    /// layout changed (a resize, the sheet's height) a camera they moved stays, and the new layout is recorded.
    /// The page's one-column map can't be dragged, so a moved flag left over from its wide form is stale and the
    /// map is refitted.
    mutating func nextFit(
        region: EvMapRegion?, layout: SmartShiftTripMapLayout, cameraMovedByUser: Bool,
        keepsDraggedCamera: Bool = false
    ) -> SmartShiftTripFitStep? {
        let pickChanged = selection.tripKey != seenKey
        seenKey = selection.tripKey
        guard let region else { return nil }
        if let framed, framed.region == region, !(pickChanged && cameraMovedByUser) {
            if framed.layout == layout { return nil }
            if keepsDraggedCamera, cameraMovedByUser {
                self.framed = Fit(region: region, layout: layout)
                return nil
            }
        }
        let animated = framed?.layout == layout
        framed = Fit(region: region, layout: layout)
        return SmartShiftTripFitStep(region: region, animated: animated)
    }
}
