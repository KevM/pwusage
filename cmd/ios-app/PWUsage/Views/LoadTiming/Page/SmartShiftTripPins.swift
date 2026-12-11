import MapKit
import PWUsageCore
import SwiftUI

/// The pins of a trips map: home and the stops, with the picked trip drawn on top. Shared by the page's map and
/// the full-screen map, so a trip looks the same in both.
@MainActor
enum SmartShiftTripPins {
    /// MapKit draws its own pins above custom annotations, so a pin at the picked trip's place (another trip, or
    /// home) is left out and the picked trip is drawn there as an annotation, which MapKit doesn't thin out where
    /// pins collide. The picked trip is therefore always visible and on top. A trip at home is not drawn over the
    /// Home pin, which would otherwise carry its name.
    @MapContentBuilder
    static func content(stops: [EvTransientMapStop], home: EvLatLng?, pick: String?) -> some MapContent {
        let picked = stops.first { $0.id == pick }
        let pickedPlace = picked.map { EvLatLng(latitude: $0.latitude, longitude: $0.longitude) }
        if let home, !(pickedPlace.map { SmartShiftTripFraming.sharePlace($0, home) } ?? false) {
            Marker("Home", systemImage: "house.fill", coordinate: coordinate(home.latitude, home.longitude))
                .tint(.gray)
        }
        ForEach(stops.filter { stop in
            let place = EvLatLng(latitude: stop.latitude, longitude: stop.longitude)
            // A trip at home is home's pin alone, unless it is the picked trip.
            if let home, SmartShiftTripFraming.sharePlace(place, home) { return false }
            return stop.id != pick && !(pickedPlace.map { SmartShiftTripFraming.sharePlace($0, place) } ?? false)
        }) { stop in
            Marker(stop.title, systemImage: "car.fill", coordinate: coordinate(stop.latitude, stop.longitude))
                .tint(pick == nil ? Color.emphasis : .gray)
        }
        if let stop = picked {
            Annotation(stop.title, coordinate: coordinate(stop.latitude, stop.longitude), anchor: .bottom) {
                PickedPin()
            }
            .annotationTitles(.visible)
        }
    }

    static func coordinate(_ latitude: Double, _ longitude: Double) -> CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }
}

/// The picked trip's pin: the emphasis color with a white ring, a little larger than the others.
private struct PickedPin: View {
    var body: some View {
        Image(systemName: "car.fill")
            // A fixed size: the circle doesn't grow with text, so the glyph mustn't either.
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(Color.onEmphasis)
            .frame(width: 36, height: 36)
            .background(Color.emphasis, in: Circle())
            .overlay(Circle().stroke(.white, lineWidth: 2))
            .shadow(radius: 2)
    }
}
