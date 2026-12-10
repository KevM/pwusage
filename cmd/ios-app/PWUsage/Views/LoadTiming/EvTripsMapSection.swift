import MapKit
import PWUsageCore
import SwiftUI

private enum PendingTripMutation {
    case setExcluded(Bool)
    case setCombined(Bool)
    case ignorePlace(label: String)
}

/// Displays planned EV trips in a native swipeable `List` below a pinned Apple MapKit map
/// (DPLA Attachment 6 §2.4). Stop coordinates stay in transient view memory only.
struct EvTripsMapSection: View {
    let api: (any EvCalendarAPI)?
    let siteID: String
    let focusedVehicleJobID: String?
    let onForecastUpdated: (EvCalendarForecast) -> Void

    @State private var trips: [EvTripForecast] = []
    @State private var homeCoord: EvLatLng?
    @State private var stops: [EvTransientMapStop] = []
    @State private var selectedDate: String = "all"
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var cameraPosition: MapCameraPosition = .automatic
    @State private var pendingMutations: [String: PendingTripMutation] = [:]
    @State private var mutationQueueOrder: [String] = []
    @State private var mutationTask: Task<Void, Never>?

    private var vehicleTrips: [EvTripForecast] {
        trips.filter { trip in
            guard let focusedVehicleJobID else { return true }
            return trip.vehicleJobId == focusedVehicleJobID
        }
    }

    private var visibleTrips: [EvTripForecast] {
        vehicleTrips.filter { selectedDate == "all" || $0.date == selectedDate }
    }

    private var tripGroups: [EvTripGroup] { EvTripGroup.group(visibleTrips) }

    private var availableDates: [String] {
        Array(Set(vehicleTrips.filter { !$0.excluded }.map(\.date))).sorted()
    }

    private var activeMapStops: [EvTransientMapStop] {
        let activeTripHashes = Set(visibleTrips.filter { !$0.excluded }.map(\.eventUidHash))
        guard !activeTripHashes.isEmpty else { return [] }
        return stops.filter { stop in
            if let focusedVehicleJobID, stop.vehicleJobId != focusedVehicleJobID { return false }
            if selectedDate != "all", stop.date != selectedDate { return false }
            return activeTripHashes.contains(stop.eventUidHash)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            if isLoading && trips.isEmpty {
                ProgressView("Loading upcoming trips")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if vehicleTrips.isEmpty {
                ContentUnavailableView(
                    "No Upcoming Trips",
                    systemImage: "car",
                    description: Text("No trips for this car in the next 10 days.")
                )
            } else {
                topMapHeader
                tripList
            }
            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
            }
        }
        .background(Color(.systemGroupedBackground))
        .task(id: siteID) { await reloadTripsAndStops() }
        .onChange(of: focusedVehicleJobID) { _, _ in
            selectedDate = "all"
            cameraPosition = .automatic
        }
        .onChange(of: availableDates) { _, dates in
            if selectedDate != "all", !dates.contains(selectedDate) {
                selectedDate = "all"
                cameraPosition = .automatic
            }
        }
        .onDisappear {
            mutationTask?.cancel()
            mutationTask = nil
            stops = []
            homeCoord = nil
        }
    }

    private var topMapHeader: some View {
        VStack(alignment: .leading, spacing: 10) {
            if availableDates.count > 1 { dateChips }
            if homeCoord != nil || !activeMapStops.isEmpty { mapCard }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
    }

    private var dateChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                dayChip(id: "all", label: "All days")
                ForEach(availableDates, id: \.self) { date in
                    dayChip(id: date, label: shortDateLabel(date))
                }
            }
        }
    }

    private func dayChip(id: String, label: String) -> some View {
        let isSelected = selectedDate == id
        return Button {
            selectedDate = id
            cameraPosition = .automatic
        } label: {
            Text(label)
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .foregroundStyle(isSelected ? Color.onEmphasis : Color.primary)
                .background(isSelected ? Color.emphasis : Color.secondary.opacity(0.14), in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private var mapCard: some View {
        Map(position: $cameraPosition) {
            if let homeCoord {
                Marker(
                    "Home",
                    systemImage: "house.fill",
                    coordinate: CLLocationCoordinate2D(latitude: homeCoord.latitude, longitude: homeCoord.longitude)
                )
                .tint(.green)
            }
            ForEach(activeMapStops) { stop in
                Marker(
                    stop.title,
                    systemImage: "car.fill",
                    coordinate: CLLocationCoordinate2D(latitude: stop.latitude, longitude: stop.longitude)
                )
                .tint(Color.accentColor)
            }
        }
        .mapStyle(.standard)
        .frame(height: 180)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .accessibilityLabel("Planned driving stops map")
    }

    private var tripList: some View {
        List {
            ForEach(Array(tripGroups.enumerated()), id: \.element.id) { groupIndex, group in
                if group.trips.count > 1 {
                    Section {
                        ForEach(Array(group.trips.enumerated()), id: \.element.stableKey) { index, trip in
                            tripRowWithActions(trip) {
                                combinedStopRow(trip, isFirst: index == 0, isLast: index == group.trips.count - 1)
                            }
                        }
                    } header: {
                        combinedGroupHeader(group)
                    } footer: {
                        if groupIndex == 0 { swipeHintFooter }
                    }
                } else if let trip = group.trips.first {
                    Section {
                        tripRowWithActions(trip) { standaloneTripRow(trip) }
                    } footer: {
                        if groupIndex == 0 { swipeHintFooter }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
    }

    private var swipeHintFooter: some View {
        Text("Swipe left to exclude · Swipe right to combine with previous stop")
            .font(.caption2)
            .foregroundStyle(.secondary)
    }

    private func standaloneTripRow(_ trip: EvTripForecast) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(trip.displayTitle)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(trip.excluded ? .secondary : .primary)
                .strikethrough(trip.excluded)
            Text(trip.subtitle(isCombinedMember: false))
                .font(.caption)
                .foregroundStyle(.secondary)
                .monospacedDigit()
        }
        .padding(.vertical, 2)
    }

    private func combinedGroupHeader(_ group: EvTripGroup) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "point.topleft.down.to.point.bottomright.curvepath.fill")
                .font(.caption2)
                .foregroundStyle(.tint)
            Text("Combined · \(group.trips.count) stops")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tint)
            Spacer(minLength: 8)
            Text(group.totalsLabel)
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
                .monospacedDigit()
        }
        .textCase(nil)
    }

    private func combinedStopRow(_ trip: EvTripForecast, isFirst: Bool, isLast: Bool) -> some View {
        HStack(spacing: 10) {
            EvTripRouteConnector(isFirst: isFirst, isLast: isLast)
            VStack(alignment: .leading, spacing: 2) {
                Text(trip.displayTitle)
                    .font(.subheadline.weight(.medium))
                Text(trip.subtitle(isCombinedMember: true))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
        }
        .padding(.vertical, 2)
    }

    private func tripRowWithActions<Content: View>(
        _ trip: EvTripForecast,
        @ViewBuilder content: () -> Content
    ) -> some View {
        content().modifier(
            EvTripRowActionsModifier(
                trip: trip,
                previousTripTitle: previousActiveTrip(before: trip)?.displayTitle,
                onToggleExcluded: { enqueueMutation(for: trip, .setExcluded(!trip.excluded)) },
                onToggleCombined: { enqueueMutation(for: trip, .setCombined(!trip.chainedFromPrevious)) },
                onIgnorePlace: { enqueueMutation(for: trip, .ignorePlace(label: trip.displayTitle)) }
            )
        )
    }

    private func previousActiveTrip(before trip: EvTripForecast) -> EvTripForecast? {
        guard !trip.excluded, trip.skipReason == nil else { return nil }
        return vehicleTrips.last { other in
            other.stableKey != trip.stableKey
                && other.vehicleJobId == trip.vehicleJobId
                && other.date == trip.date
                && !other.excluded
                && other.skipReason == nil
                && other.startAt < trip.startAt
        }
    }

    private func reloadTripsAndStops() async {
        guard let api else { return }
        isLoading = true
        defer { isLoading = false }
        errorMessage = nil
        do {
            let loadedTrips = try await api.fetchEvCalendarTrips(siteID: siteID)
            let loadedStops = try await api.fetchEvTransientMapStops(siteID: siteID, date: nil)
            trips = loadedTrips.trips
            homeCoord = loadedStops.home ?? loadedTrips.home
            stops = loadedStops.stops
            cameraPosition = .automatic
        } catch {
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not load upcoming trips."
        }
    }

    private func enqueueMutation(for trip: EvTripForecast, _ mutation: PendingTripMutation) {
        let key = trip.stableKey
        errorMessage = nil
        applyLocalMutation(key: key, mutation: mutation)
        pendingMutations[key] = mutation
        if !mutationQueueOrder.contains(key) { mutationQueueOrder.append(key) }
        guard mutationTask == nil else { return }
        mutationTask = Task { await drainMutationQueue() }
    }

    private func drainMutationQueue() async {
        defer { mutationTask = nil }
        guard let api else { return }
        var latestForecast: EvCalendarForecast?
        var shouldRefreshStops = false
        while !mutationQueueOrder.isEmpty {
            let key = mutationQueueOrder.removeFirst()
            guard let mutation = pendingMutations.removeValue(forKey: key),
                  let currentTrip = trips.first(where: { $0.stableKey == key })
            else { continue }
            do {
                let result = try await executeMutation(api: api, tripID: currentTrip.id, mutation: mutation)
                mergeServerTrips(result.trips)
                if let forecast = result.forecast { latestForecast = forecast }
                if case .setExcluded = mutation { /* activeMapStops filters locally */ } else {
                    shouldRefreshStops = true
                }
            } catch {
                errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not update trip."
                await reloadTripsAndStops()
                return
            }
        }
        if let latestForecast { onForecastUpdated(latestForecast) }
        if shouldRefreshStops,
           let reloadedStops = try? await api.fetchEvTransientMapStops(siteID: siteID, date: nil) {
            stops = reloadedStops.stops
        }
    }

    private func executeMutation(
        api: any EvCalendarAPI,
        tripID: Int,
        mutation: PendingTripMutation
    ) async throws -> EvTripMutationResponse {
        switch mutation {
        case .setExcluded(let excluded):
            try await api.setEvTripExcluded(siteID: siteID, tripID: tripID, excluded: excluded)
        case .setCombined(let combined):
            try await api.setEvTripChained(siteID: siteID, tripID: tripID, chained: combined)
        case .ignorePlace(let label):
            try await api.ignoreEvTripLocation(siteID: siteID, tripID: tripID, label: label)
        }
    }

    private func applyLocalMutation(key: String, mutation: PendingTripMutation) {
        guard let index = trips.firstIndex(where: { $0.stableKey == key }) else { return }
        switch mutation {
        case .setExcluded(let excluded):
            trips[index] = trips[index].with(excluded: excluded)
        case .setCombined(let combined):
            trips[index] = trips[index].with(chainedFromPrevious: combined)
        case .ignorePlace:
            trips[index] = trips[index].with(excluded: true, skipReason: "ignored_location")
        }
    }

    private func mergeServerTrips(_ serverTrips: [EvTripForecast]) {
        trips = serverTrips.map { trip in
            guard let pending = pendingMutations[trip.stableKey] else { return trip }
            switch pending {
            case .setExcluded(let excluded): return trip.with(excluded: excluded)
            case .setCombined(let combined): return trip.with(chainedFromPrevious: combined)
            case .ignorePlace: return trip.with(excluded: true, skipReason: "ignored_location")
            }
        }
    }

    private func shortDateLabel(_ isoDate: String) -> String {
        EvCalendarDateFormatting.coveredThrough(isoDate, locale: .current) ?? isoDate
    }
}
