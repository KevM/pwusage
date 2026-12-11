import MapKit
import PWUsageCore
import SwiftUI

/// What the owner of the page keeps for the trips and their map. The page rebuilds its trips when the width
/// crosses the two-column line, so the pick and the camera can't live inside them.
struct SmartShiftTripMapState {
    var selection = SmartShiftTripSelection()
    var camera: MapCameraPosition = .automatic
    /// The region the camera was last sent to, so a redraw doesn't undo a drag.
    var framed: EvMapRegion?

    /// A different job has its own trips.
    mutating func reset() { self = Self() }
}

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

    private var isOverlaid: Bool { !isWide && !dynamicTypeSize.isAccessibilitySize }

    var body: some View {
        if shownStops.isEmpty {
            list(.card)
        } else if isWide {
            map(isInteractive: true)
                .frame(minHeight: 320, maxHeight: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: Self.corner))
        } else if dynamicTypeSize.isAccessibilitySize {
            VStack(spacing: 14) {
                tappableMap(uncoveredHeight: Self.stackedMapHeight)
                    .frame(height: Self.stackedMapHeight)
                    .clipShape(RoundedRectangle(cornerRadius: Self.corner))
                list(.card)
            }
        } else {
            overlaid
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
        .onChange(of: listHeight) {
            // The uncovered part changed (first measurement, or text size), so fit again inside it.
            state.framed = nil
            fit(region, animated: false)
        }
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
        let selected = state.selection.tripKey
        return Map(position: $state.camera, interactionModes: isInteractive ? .all : []) {
            if let home = mapStops?.home {
                Marker("Home", systemImage: "house.fill", coordinate: Self.coordinate(home.latitude, home.longitude))
                    .tint(.gray)
            }
            ForEach(shownStops) { stop in
                Marker(
                    stop.title, systemImage: "car.fill", coordinate: Self.coordinate(stop.latitude, stop.longitude)
                )
                .tint(selected == nil || selected == stop.id ? Color.emphasis : .gray)
            }
        }
        .mapStyle(.standard)
        // A pin stands above its point, so the top needs room that the bottom, with its labels, doesn't.
        .safeAreaPadding(.top, Self.pinHeadroom)
        .onChange(of: region, initial: true) { _, new in
            if !isOverlaid || listHeight > 0 { fit(new, animated: true) }
        }
        .accessibilityLabel(mapLabel)
    }

    private var mapLabel: String {
        let count = shownStops.count
        return count == 1 ? "Map of home and 1 upcoming trip" : "Map of home and \(count) upcoming trips"
    }

    private static func coordinate(_ latitude: Double, _ longitude: Double) -> CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }

    /// Moves the camera to `region` unless it is already there. Nothing to fit leaves the map alone.
    private func fit(_ region: EvMapRegion?, animated: Bool) {
        guard let region, region != state.framed else { return }
        let isFirst = state.framed == nil
        state.framed = region
        let target = MapCameraPosition.region(MKCoordinateRegion(
            center: Self.coordinate(region.center.latitude, region.center.longitude),
            span: MKCoordinateSpan(latitudeDelta: region.latitudeDelta, longitudeDelta: region.longitudeDelta)))
        if animated, !isFirst, !reduceMotion {
            withAnimation(.easeInOut(duration: 0.5)) { state.camera = target }
        } else {
            state.camera = target
        }
    }
}
