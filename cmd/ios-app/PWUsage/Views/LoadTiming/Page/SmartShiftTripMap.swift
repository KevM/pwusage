import MapKit
import PWUsageCore
import SwiftUI

/// A car's trips with the map behind them.
///
/// - One column: a card of fixed height with the list over the lower part of the map. The map's content is
///   inset by the list's measured height, so fitting and Apple's logo and legal link use the part left uncovered.
///   The map can't be dragged or zoomed; a tap on it opens the full map.
/// - Accessibility text sizes: the map above the list, because a list at that size would cover the map.
/// - Two columns: the map alone, filling the right side and free to drag and zoom. The list is in the left column
///   (`SmartShiftTripsSection`, built by the owner).
/// - No stop for any shown trip: the list alone.
///
/// The stops are the ones in memory (`EvMapStops`), never saved.
struct SmartShiftTripMap: View {
    let summary: EvTripSummary
    let timeZoneID: String
    let mapStops: EvMapStops?
    @Binding var state: SmartShiftTripMapState
    let onSeeAll: () -> Void

    @Environment(\.smartShiftTwoColumns) private var isWide
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var listHeight: CGFloat = 0

    private static let cardHeight: CGFloat = 400
    private static let stackedMapHeight: CGFloat = 260
    /// Room kept clear above the list for the map itself, and for Apple's logo and legal link.
    private static let minimumUncovered: CGFloat = 170
    private static let pinHeadroom: CGFloat = 36
    private static let legalLinkClearance: CGFloat = 44
    private static let corner: CGFloat = 14

    private var shownKeys: [String] { summary.next.map(\.stableKey) }
    private var shownStops: [EvTransientMapStop] {
        SmartShiftTripFraming.stops(for: shownKeys, in: mapStops?.stops ?? [])
    }

    private var region: EvMapRegion? {
        SmartShiftTripFraming.region(
            selection: state.selection, shown: shownKeys, stops: mapStops?.stops ?? [], home: mapStops?.home)
    }

    private var layout: SmartShiftTripMapLayout {
        if isWide { return .wide }
        return dynamicTypeSize.isAccessibilitySize ? .stacked : .overlaid(inset: Int(listHeight.rounded()))
    }

    var body: some View {
        if shownStops.isEmpty {
            list(.card)
        } else {
            switch layout {
            case .wide:
                map(isInteractive: true)
                    .frame(minHeight: 320, maxHeight: .infinity)
                    .clipShape(RoundedRectangle(cornerRadius: Self.corner))
            case .stacked:
                VStack(spacing: 14) {
                    tappableMap(uncoveredHeight: Self.stackedMapHeight)
                        .frame(height: Self.stackedMapHeight)
                        .clipShape(RoundedRectangle(cornerRadius: Self.corner))
                    list(.card)
                }
            case .overlaid:
                overlaid
            }
        }
    }

    private var overlaid: some View {
        let height = max(Self.cardHeight, listHeight + Self.minimumUncovered)
        return ZStack(alignment: .bottom) {
            tappableMap(uncoveredHeight: height - listHeight)
                .safeAreaPadding(.bottom, listHeight)
            list(.overlay)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 }
        }
        .frame(height: height)
        .clipShape(RoundedRectangle(cornerRadius: Self.corner))
    }

    private func list(_ style: SmartShiftTripsSection.Style) -> some View {
        SmartShiftTripsSection(
            summary: summary, timeZoneID: timeZoneID, selectedKey: state.selection.tripKey,
            onSelect: { state.selection.tap($0.stableKey) }, onSeeAll: onSeeAll, style: style)
    }

    /// A map that can't be dragged: a tap on it opens the full map. The tap area stops short of the bottom of
    /// the uncovered part, so it never takes the tap meant for Apple's legal link.
    private func tappableMap(uncoveredHeight: CGFloat) -> some View {
        map(isInteractive: false)
            .overlay(alignment: .top) {
                Color.clear
                    .frame(height: max(0, uncoveredHeight - Self.legalLinkClearance))
                    .contentShape(Rectangle())
                    .onTapGesture(perform: onSeeAll)
                    .accessibilityHidden(true)
            }
    }

    private func map(isInteractive: Bool) -> some View {
        Map(position: $state.camera, interactionModes: isInteractive ? .all : []) { mapContent }
            .mapStyle(.standard)
            // A pin stands above its point, so the top needs room that the bottom, with its labels, doesn't.
            .safeAreaPadding(.top, Self.pinHeadroom)
            // Out of sight until the first fit, so it never shows its automatic camera and then jumps.
            .opacity(state.hasFit ? 1 : 0)
            .onChange(of: FitTrigger(region: region, layout: layout, pick: state.selection.tripKey), initial: true) {
                fit()
            }
            .accessibilityLabel(mapLabel)
            .accessibilityHint("See all trips opens the full map")
    }

    /// Home and the stops. MapKit draws its own pins above custom annotations, so a pin at the picked trip's
    /// place (another trip, or home) is left out and the picked trip is drawn there as an annotation, which
    /// MapKit doesn't thin out where pins collide. The picked trip is therefore always visible and on top.
    @MapContentBuilder private var mapContent: some MapContent {
        let pick = state.selection.tripKey
        let picked = shownStops.first { $0.id == pick }
        let pickedPlace = picked.map { EvLatLng(latitude: $0.latitude, longitude: $0.longitude) }
        if let home = mapStops?.home, !(pickedPlace.map { SmartShiftTripFraming.sharePlace($0, home) } ?? false) {
            Marker("Home", systemImage: "house.fill", coordinate: Self.coordinate(home.latitude, home.longitude))
                .tint(.gray)
        }
        ForEach(shownStops.filter { stop in
            stop.id != pick && !(pickedPlace.map {
                SmartShiftTripFraming.sharePlace($0, EvLatLng(latitude: stop.latitude, longitude: stop.longitude))
            } ?? false)
        }) { stop in
            Marker(stop.title, systemImage: "car.fill", coordinate: Self.coordinate(stop.latitude, stop.longitude))
                .tint(pick == nil ? Color.emphasis : .gray)
        }
        if let stop = picked {
            Annotation(
                stop.title, coordinate: Self.coordinate(stop.latitude, stop.longitude), anchor: .bottom
            ) {
                PickedPin()
            }
            .annotationTitles(.visible)
        }
    }

    private var mapLabel: String {
        let count = shownStops.count
        return count == 1 ? "Map of home and 1 upcoming trip" : "Map of home and \(count) upcoming trips"
    }

    private static func coordinate(_ latitude: Double, _ longitude: Double) -> CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }

    private struct FitTrigger: Equatable {
        let region: EvMapRegion?
        let layout: SmartShiftTripMapLayout
        let pick: String?
    }

    /// Sends the camera where the state says, once the list has been measured.
    private func fit() {
        if case .overlaid(let inset) = layout, inset == 0 { return }
        guard let step = state.nextFit(
            region: region, layout: layout, cameraMovedByUser: state.camera.positionedByUser) else { return }
        let target = MapCameraPosition.region(MKCoordinateRegion(
            center: Self.coordinate(step.region.center.latitude, step.region.center.longitude),
            span: MKCoordinateSpan(
                latitudeDelta: step.region.latitudeDelta, longitudeDelta: step.region.longitudeDelta)))
        if step.animated, !reduceMotion {
            withAnimation(.easeInOut(duration: 0.5)) { state.camera = target }
        } else {
            state.camera = target
        }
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
