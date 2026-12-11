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
            list(.card, selectsOnMap: false)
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

    /// Without a map the rows are plain: there is nothing to show a trip on.
    private func list(_ style: SmartShiftTripsSection.Style, selectsOnMap: Bool = true) -> some View {
        SmartShiftTripsSection(
            summary: summary, timeZoneID: timeZoneID, selectedKey: state.selection.pick(among: shownKeys),
            onSelect: selectsOnMap ? { state.selection.tap($0.stableKey) } : nil, onSeeAll: onSeeAll, style: style)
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
                    // The element that takes the tap is the one VoiceOver offers, beside the map's own pins.
                    .accessibilityElement()
                    .accessibilityLabel("See all trips")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction(named: "See all trips", onSeeAll)
            }
    }

    private func map(isInteractive: Bool) -> some View {
        Map(position: $state.camera, interactionModes: isInteractive ? .all : []) { mapContent }
            .mapStyle(.standard)
            // A pin stands above its point, so the top needs room that the bottom, with its labels, doesn't.
            .safeAreaPadding(.top, Self.pinHeadroom)
            // Out of sight until the first fit, so it never shows its automatic camera and then jumps.
            .opacity(state.hasFit ? 1 : 0)
            .onChange(of: fitTrigger, initial: true) { fit() }
            // Contain, so the label names the map and its pins stay reachable one by one.
            .accessibilityElement(children: .contain)
            .accessibilityLabel(mapLabel)
    }

    private var mapContent: some MapContent {
        let pick = state.selection.pick(among: shownKeys)
        return SmartShiftTripPins.content(
            stops: shownStops, home: mapStops?.home, focus: pick.map { [$0] }, pick: pick)
    }

    private var mapLabel: String {
        let count = shownStops.count
        return count == 1 ? "Map of home and 1 upcoming trip" : "Map of home and \(count) upcoming trips"
    }

    /// What sends the camera. `hasFit` is part of it: a reset (another job) can land after the new map's first
    /// fit, and must always lead to a new one.
    private struct FitTrigger: Equatable {
        let region: EvMapRegion?
        let layout: SmartShiftTripMapLayout
        let pick: String?
        let hasFit: Bool
    }

    private var fitTrigger: FitTrigger {
        FitTrigger(region: region, layout: layout, pick: state.selection.tripKey, hasFit: state.hasFit)
    }

    /// Sends the camera where the state says, once the list has been measured.
    private func fit() {
        if case .overlaid(let inset) = layout, inset == 0 { return }
        guard let step = state.nextFit(
            region: region, layout: layout, cameraMovedByUser: state.camera.positionedByUser) else { return }
        let target = MapCameraPosition.region(MKCoordinateRegion(
            center: SmartShiftTripPins.coordinate(step.region.center.latitude, step.region.center.longitude),
            span: MKCoordinateSpan(
                latitudeDelta: step.region.latitudeDelta, longitudeDelta: step.region.longitudeDelta)))
        if step.animated, !reduceMotion {
            withAnimation(.easeInOut(duration: 0.5)) { state.camera = target }
        } else {
            state.camera = target
        }
    }
}
