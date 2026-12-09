import MapKit
import PWUsageCore
import SwiftUI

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
    @State private var openSwipeTripID: Int?
    @State private var ownForecastToken: String?

    private var vehicleTrips: [EvTripForecast] {
        trips.filter { trip in
            guard let focusedVehicleJobID else { return true }
            return trip.vehicleJobId == focusedVehicleJobID
        }
    }

    private var visibleTrips: [EvTripForecast] {
        vehicleTrips.filter { selectedDate == "all" || $0.date == selectedDate }
    }

    private var tripGroups: [EvTripGroup] {
        EvTripGroup.group(visibleTrips)
    }

    private var availableDates: [String] {
        Array(Set(vehicleTrips.map(\.date))).sorted()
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
            openSwipeTripID = nil
            cameraPosition = .automatic
        }
        .onDisappear {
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
            openSwipeTripID = nil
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
        Text("Swipe a trip to combine or exclude")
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
            ForEach(Array(group.trips.enumerated()), id: \.element.id) { index, trip in
                if index > 0 { Divider().padding(.leading, 30) }
                swipeRow(for: trip) {
                    combinedStopRow(
                        trip,
                        isFirst: index == 0,
                        isLast: index == group.trips.count - 1
                    )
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
            tripID: trip.id,
            isExcluded: trip.excluded,
            isCombined: trip.chainedFromPrevious,
            canCombine: previous != nil,
            previousTripTitle: previous?.displayTitle,
            openTripID: $openSwipeTripID,
            onToggleExcluded: { Task { await toggleExcluded(trip) } },
            onToggleCombined: { Task { await toggleCombined(trip) } },
            onIgnorePlace: { Task { await ignorePlace(trip) } },
            content: content
        )
    }

    private func previousActiveTrip(before trip: EvTripForecast) -> EvTripForecast? {
        guard !trip.excluded, trip.skipReason == nil else { return nil }
        return vehicleTrips.last { other in
            other.id != trip.id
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

    private func toggleCombined(_ trip: EvTripForecast) async {
        guard let api else { return }
        let snapshot = trips
        let targetChained = !trip.chainedFromPrevious
        errorMessage = nil
        withAnimation(.snappy(duration: 0.25)) {
            replaceLocalTrip(id: trip.id) { $0.with(chainedFromPrevious: targetChained) }
        }
        do {
            let result = try await api.setEvTripChained(siteID: siteID, tripID: trip.id, chained: targetChained)
            applyMutationResult(result)
            if let reloadedStops = try? await api.fetchEvTransientMapStops(siteID: siteID, date: nil) {
                stops = reloadedStops.stops
            }
        } catch {
            withAnimation(.snappy(duration: 0.25)) { trips = snapshot }
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not update trip."
        }
    }

    private func toggleExcluded(_ trip: EvTripForecast) async {
        guard let api else { return }
        let snapshot = trips
        let targetExcluded = !trip.excluded
        errorMessage = nil
        withAnimation(.snappy(duration: 0.25)) {
            replaceLocalTrip(id: trip.id) { $0.with(excluded: targetExcluded) }
        }
        do {
            let result = try await api.setEvTripExcluded(siteID: siteID, tripID: trip.id, excluded: targetExcluded)
            applyMutationResult(result)
        } catch {
            withAnimation(.snappy(duration: 0.25)) { trips = snapshot }
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not update trip."
        }
    }

    private func ignorePlace(_ trip: EvTripForecast) async {
        guard let api else { return }
        let snapshot = trips
        errorMessage = nil
        withAnimation(.snappy(duration: 0.25)) {
            replaceLocalTrip(id: trip.id) { $0.with(excluded: true, skipReason: "ignored_location") }
        }
        do {
            let result = try await api.ignoreEvTripLocation(siteID: siteID, tripID: trip.id, label: trip.displayTitle)
            applyMutationResult(result)
            if let reloadedStops = try? await api.fetchEvTransientMapStops(siteID: siteID, date: nil) {
                stops = reloadedStops.stops
            }
        } catch {
            withAnimation(.snappy(duration: 0.25)) { trips = snapshot }
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not ignore location."
        }
    }

    private func replaceLocalTrip(id: Int, transform: (EvTripForecast) -> EvTripForecast) {
        guard let index = trips.firstIndex(where: { $0.id == id }) else { return }
        trips[index] = transform(trips[index])
    }

    private func applyMutationResult(_ result: EvTripMutationResponse) {
        withAnimation(.snappy(duration: 0.2)) {
            trips = result.trips
        }
        if let forecast = result.forecast {
            ownForecastToken = forecast.generatedAt
            onForecastUpdated(forecast)
        }
    }

    private func shortDateLabel(_ isoDate: String) -> String {
        EvCalendarDateFormatting.coveredThrough(isoDate, locale: .current) ?? isoDate
    }
}
