import MapKit
import PWUsageCore
import SwiftUI

/// Every trip of a car on a full-screen map.
///
/// - One column: the map fills the screen and the list is a sheet over it that drags between small, medium and
///   large. The sheet can't be swiped away, and it goes with the screen. Done is on the map, and in the sheet
///   at large, where the sheet covers the map. Swiping the list scrolls it and never grows the sheet, and a
///   trip or day tapped at large brings the sheet down to medium, so the map it moves is in sight. The map is
///   fitted to the part the sheet leaves free, and Apple's logo and legal link stay above its smallest height.
/// - Two columns (640 pt of width, never at accessibility text sizes): the list is a panel on the left.
/// - No stop for any trip: the list alone.
///
/// While a day or trip is picked, its drives are drawn as Apple Maps suggests them (`EvTripRoutes`). The pins never
/// wait for the lines, and the lines say nothing of distance: the list's miles are the server's own estimate.
///
/// The stops are the page's, in memory (`EvMapStops`); the trips are this screen's own, because it changes them.
struct EvTripsScreen: View {
    let mapStops: EvMapStops?
    let timeZoneID: String
    /// Asks the page's gate for stops, which fetches only when it must.
    let requestStops: () async -> Void
    let onClose: () -> Void
    let model: EvTripsModel
    /// False until the request for stops has answered, so "no locations" isn't said while they are on the way.
    @State private var stopsSettled = false

    @State private var mapState = SmartShiftTripMapState()
    @State private var routes = EvTripRoutes()
    @State private var detent: PresentationDetent = .medium
    /// Bumped by Show All, so a map the person has moved goes back even when the focus was already all.
    @State private var showAllCount = 0

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var smallDetentHeight: CGFloat = 150

    private static let panelWidth: CGFloat = 380
    private static let pinHeadroom: CGFloat = 36
    /// Room kept between the sheet's top edge and the map's bottom, so Apple's logo and legal link stay clear of it.
    private static let legalLinkClearance: CGFloat = 24

    init(
        model: EvTripsModel, mapStops: EvMapStops?, timeZoneID: String,
        requestStops: @escaping () async -> Void, onClose: @escaping () -> Void
    ) {
        self.model = model
        self.mapStops = mapStops
        self.timeZoneID = timeZoneID
        self.requestStops = requestStops
        self.onClose = onClose
    }

    private var stops: [EvTransientMapStop] { mapStops?.stops ?? [] }
    private var home: EvLatLng? { mapStops?.home ?? model.home }
    private var pinned: [EvTransientMapStop] { model.pinnedStops(in: stops) }
    private var hasMap: Bool { !pinned.isEmpty }
    /// The trips that stay pins when a day or trip is in focus; the others become dots. Nil for all of them.
    private var focusedPins: Set<String>? {
        model.focus == .all ? nil : Set(model.framedStops(in: stops).map(\.id))
    }

    /// The picked trip, when it has a place in the plan: a skipped one has no pin, and must not gray the others.
    private var pick: String? {
        if case .trip(let key) = model.focus, model.plannedKeys.contains(key) { key } else { nil }
    }

    var body: some View {
        GeometryReader { proxy in
            let isWide = SmartShiftPageLayout.usesTwoColumns(
                width: proxy.size.width, isAccessibilitySize: dynamicTypeSize.isAccessibilitySize)
            let fullHeight = proxy.size.height + proxy.safeAreaInsets.top + proxy.safeAreaInsets.bottom
            Group {
                if !hasMap {
                    listAlone
                } else if isWide {
                    HStack(spacing: 0) {
                        panel.frame(width: min(Self.panelWidth, proxy.size.width * 0.45))
                        map(layout: .wide, inset: 0)
                    }
                } else {
                    let inset = sheetInset(fullHeight: fullHeight)
                    map(layout: .overlaid(inset: Int(inset.rounded())), inset: inset)
                        .overlay(alignment: .topTrailing) { closeButton }
                        .sheet(isPresented: .constant(true)) { sheetList }
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .background(Color(.systemGroupedBackground).ignoresSafeArea())
        .task { await model.reload() }
        // Asked again once the list has loaded, in case an earlier ask failed with it (then Try Again was tapped).
        .task(id: model.phase == .ready) {
            await requestStops()
            guard !Task.isCancelled else { return }
            stopsSettled = true
        }
        // The stored small height is for the old text size.
        .onChange(of: dynamicTypeSize) { detent = .medium }
    }

    // MARK: - Lists

    private var listAlone: some View {
        NavigationStack {
            EvTripsList(
                model: model, timeZoneID: timeZoneID,
                noMapNote: stopsSettled && model.plannedCount > 0 && model.phase == .ready
                    ? "No trip locations to show on a map" : nil,
                selectsOnMap: false)
                .navigationTitle("Upcoming Trips")
                .inlineNavigationTitle()
                .toolbar { toolbar(showsDone: true) }
        }
    }

    private var panel: some View {
        NavigationStack {
            EvTripsList(model: model, timeZoneID: timeZoneID)
                .navigationTitle("Upcoming Trips")
                .inlineNavigationTitle()
                .toolbar { toolbar(showsDone: true) }
        }
    }

    private var sheetList: some View {
        NavigationStack {
            ScrollViewReader { scroller in
                EvTripsList(model: model, timeZoneID: timeZoneID)
                    .onChange(of: model.focus) { uncoverMap(scroller) }
            }
            .navigationTitle("Upcoming Trips")
            .inlineNavigationTitle()
            .toolbar { toolbar(showsDone: sheetHasDone) }
        }
        .presentationDetents([.height(smallDetentHeight), .medium, .large], selection: $detent)
        // By default a swipe up the list grows the sheet over the map before it scrolls.
        .presentationContentInteraction(.scrolls)
        .presentationBackgroundInteraction(.enabled)
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled()
    }

    /// Brings a full sheet down to medium once something on the map is picked. The picked row is then scrolled
    /// into the shorter list, since the sheet shrinks from the bottom and would hide one tapped low in it. Only
    /// then, because the last rows can't go any higher while the list is at its full height.
    private func uncoverMap(_ scroller: ScrollViewProxy) {
        guard detent == .large, verticalSizeClass != .compact, let key = model.focusedRowKey else { return }
        let animation: Animation? = reduceMotion ? nil : .default
        withAnimation(animation) {
            detent = .medium
        } completion: {
            withAnimation(animation) { scroller.scrollTo(key, anchor: .center) }
        }
    }

    /// Whether the sheet carries Done, which is when it can cover the map's: at the large detent, and wherever
    /// the screen is too short to show the map beside a sheet (a phone on its side, where the sheet takes the
    /// whole height whatever its detent). Never the choice of columns, which is by width alone.
    private var sheetHasDone: Bool { detent == .large || verticalSizeClass == .compact }

    /// A way out that doesn't depend on the sheet: on the map itself. When the sheet covers it, the sheet's own
    /// Done takes over, so there is one close button at a time.
    @ViewBuilder private var closeButton: some View {
        if !sheetHasDone {
            Button("Done", action: onClose)
                .font(.body.weight(.semibold))
                .padding(.horizontal, 16)
                .frame(minWidth: 44, minHeight: 44)
                .background(.regularMaterial, in: Capsule())
                .padding(.horizontal, 16)
                .padding(.top, 8)
        }
    }

    @ToolbarContentBuilder private func toolbar(showsDone: Bool) -> some ToolbarContent {
        ToolbarItem(placement: .confirmationAction) {
            if showsDone { Button("Done", action: onClose).frame(minWidth: 44, minHeight: 44) }
        }
        ToolbarItem(placement: .cancellationAction) {
            if model.focus != .all {
                Button("Show All") {
                    model.showAll()
                    showAllCount += 1
                }
                .frame(minHeight: 44)
            }
        }
    }

    // MARK: - Map

    /// How much of the map's bottom the sheet covers: its small height, half the screen at medium, and at large
    /// the same as medium, since nothing could be fitted above a full sheet. Plus room for the logo.
    private func sheetInset(fullHeight: CGFloat) -> CGFloat {
        (detent == .height(smallDetentHeight) ? smallDetentHeight : fullHeight / 2) + Self.legalLinkClearance
    }

    private func map(layout: SmartShiftTripMapLayout, inset: CGFloat) -> some View {
        let legs = model.routeLegs(stops: stops, home: home)
        return Map(position: $mapState.camera) {
            ForEach(routes.drawn(legs), id: \.leg) { route in
                MapPolyline(route.line)
                    .stroke(Color.emphasis, style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
            }
            SmartShiftTripPins.content(stops: pinned, home: home, focus: focusedPins, pick: pick)
        }
        .mapStyle(.standard)
        .safeAreaPadding(.top, Self.pinHeadroom)
        .safeAreaPadding(.bottom, inset)
        .opacity(mapState.hasFit ? 1 : 0)
        .task(id: legs) { await routes.load(legs) }
        .onChange(of: FitTrigger(region: region, layout: layout, key: fitKey), initial: true) { fit(layout) }
        // Contain, so the label names the map and its pins stay reachable one by one.
        .accessibilityElement(children: .contain)
        .accessibilityLabel(mapLabel)
        .ignoresSafeArea(edges: layout == .wide ? [] : .all)
    }

    private var region: EvMapRegion? { model.region(stops: stops, home: home) }

    private var fitKey: String {
        switch model.focus {
        case .all: "all:\(showAllCount)"
        case .day(let date): "day:\(date)"
        case .trip(let key): "trip:\(key)"
        }
    }

    private var mapLabel: String {
        let count = pinned.count
        return count == 1 ? "Map of home and 1 upcoming trip" : "Map of home and \(count) upcoming trips"
    }

    private struct FitTrigger: Equatable {
        let region: EvMapRegion?
        let layout: SmartShiftTripMapLayout
        let key: String
    }

    private func fit(_ layout: SmartShiftTripMapLayout) {
        if case .overlaid(let inset) = layout, inset == 0 { return }
        mapState.selection.tripKey = fitKey
        guard let step = mapState.nextFit(
            region: region, layout: layout, cameraMovedByUser: mapState.camera.positionedByUser,
            keepsDraggedCamera: true) else { return }
        let target = MapCameraPosition.region(MKCoordinateRegion(
            center: SmartShiftTripPins.coordinate(step.region.center.latitude, step.region.center.longitude),
            span: MKCoordinateSpan(
                latitudeDelta: step.region.latitudeDelta, longitudeDelta: step.region.longitudeDelta)))
        if step.animated, !reduceMotion {
            withAnimation(.easeInOut(duration: 0.5)) { mapState.camera = target }
        } else {
            mapState.camera = target
        }
    }
}
