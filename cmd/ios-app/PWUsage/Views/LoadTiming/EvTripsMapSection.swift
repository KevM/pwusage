import MapKit
import PWUsageCore
import SwiftUI

private enum PendingTripMutation {
    case setExcluded(Bool)
    case setCombined(Bool)
    case ignorePlace(label: String)
}

/// Displays planned EV trips alongside an Apple MapKit map of the day's stops
/// (DPLA Attachment 6 §2.4). Stop coordinates stay in transient view memory only.
struct EvTripsMapSection: View {
    let api: (any EvCalendarAPI)?
    let siteID: String
    let focusedVehicleJobID: String?
    var refreshToken: String = ""
    let onForecastUpdated: (EvCalendarForecast) -> Void

    @State private var trips: [EvTripForecast] = []
    @State private var homeCoord: EvLatLng?
    @State private var stops: [EvTransientMapStop] = []
    @State private var selectedDate: String = "all"
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var cameraPosition: MapCameraPosition = .automatic
    @State private var openSwipeTripKey: String?
    @State private var ownForecastToken: String?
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

    private var availableDates: [String] { Array(Set(vehicleTrips.map(\.date))).sorted() }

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
        VStack(alignment: .leading, spacing: 12) {
            if isLoading && trips.isEmpty {
                ProgressView("Loading upcoming trips")
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if vehicleTrips.isEmpty {
                Text("No upcoming trips for this car in the next 10 days.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                if availableDates.count > 1 { dateChips }
                if homeCoord != nil || !activeMapStops.isEmpty { mapCard }
                tripListHeader
                tripList
            }
            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
        }
        .task(id: "\(siteID):\(refreshToken)") {
            if let ownForecastToken, !refreshToken.isEmpty, refreshToken == ownForecastToken {
                return
            }
            await reloadTripsAndStops()
        }
        .onChange(of: focusedVehicleJobID) { _, _ in
            selectedDate = "all"
            openSwipeTripKey = nil
            cameraPosition = .automatic
        }
        .onDisappear {
            mutationTask?.cancel()
            mutationTask = nil
            stops = []
            homeCoord = nil
        }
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
            openSwipeTripKey = nil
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
        .frame(height: 185)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .accessibilityLabel("Planned driving stops map")
    }

    private var tripListHeader: some View {
        Text("Swipe left to exclude · Swipe right to combine")
            .font(.caption2)
            .foregroundStyle(.tertiary)
    }

    private var tripList: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(tripGroups) { group in
                if group.trips.count > 1 {
                    combinedTripCard(group)
                } else if let trip = group.trips.first {
                    standaloneTripCard(trip)
                }
            }
        }
    }

    private func standaloneTripCard(_ trip: EvTripForecast) -> some View {
        swipeRow(for: trip) {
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
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.08))
        }
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private func combinedTripCard(_ group: EvTripGroup) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            combinedGroupHeader(group)
            ForEach(Array(group.trips.enumerated()), id: \.element.stableKey) { index, trip in
                if index > 0 { Divider().padding(.leading, 30) }
                swipeRow(for: trip) {
                    combinedStopRow(trip, isFirst: index == 0, isLast: index == group.trips.count - 1)
                }
            }
        }
        .background(Color.accentColor.opacity(0.06))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(Color.accentColor.opacity(0.22), lineWidth: 1)
        )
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
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(Color.accentColor.opacity(0.08))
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
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(Color.accentColor.opacity(0.04))
    }

    private func swipeRow<Content: View>(
        for trip: EvTripForecast,
        @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        let previous = previousActiveTrip(before: trip)
        return EvTripSwipeRow(
            tripKey: trip.stableKey,
            isExcluded: trip.excluded,
            isCombined: trip.chainedFromPrevious,
            canCombine: previous != nil,
            previousTripTitle: previous?.displayTitle,
            openTripKey: $openSwipeTripKey,
            onToggleExcluded: { enqueueMutation(for: trip, .setExcluded(!trip.excluded)) },
            onToggleCombined: { enqueueMutation(for: trip, .setCombined(!trip.chainedFromPrevious)) },
            onIgnorePlace: { enqueueMutation(for: trip, .ignorePlace(label: trip.displayTitle)) },
            content: content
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
        if let latestForecast {
            ownForecastToken = latestForecast.generatedAt
            onForecastUpdated(latestForecast)
        }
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
