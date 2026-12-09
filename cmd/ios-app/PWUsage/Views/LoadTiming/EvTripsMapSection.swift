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
    @State private var ignoringTripID: Int?

    private var vehicleTrips: [EvTripForecast] {
        trips.filter { trip in
            guard let focusedVehicleJobID else { return true }
            return trip.vehicleJobId == focusedVehicleJobID
        }
    }

    private var visibleTrips: [EvTripForecast] {
        vehicleTrips.filter { selectedDate == "all" || $0.date == selectedDate }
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
                tripList
            }
            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
        }
        .task(id: "\(siteID):\(refreshToken)") { await reloadTripsAndStops() }
        .onChange(of: focusedVehicleJobID) { _, _ in
            selectedDate = "all"
            cameraPosition = .automatic
        }
        .onDisappear {
            // Transient map coordinates live only while the expanded view is shown.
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
        .frame(height: 200)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .accessibilityLabel("Planned driving stops map")
    }

    private var tripList: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(visibleTrips) { trip in
                tripRow(trip)
            }
        }
    }

    private func tripRow(_ trip: EvTripForecast) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(trip.displayTitle)
                        .font(.subheadline.weight(.medium))
                        .strikethrough(trip.excluded)
                    Text(tripMetricsLine(trip))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
                Spacer(minLength: 8)
                Button(trip.excluded ? "Include" : "Exclude") {
                    Task { await toggleExcluded(trip) }
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.bordered)
                .disabled(ignoringTripID == trip.id)
            }
            tripRowFooter(trip)
        }
        .padding(10)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
    }

    private func tripRowFooter(_ trip: EvTripForecast) -> some View {
        HStack(spacing: 12) {
            if let reason = trip.skipReason {
                Text(reasonLabel(reason))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            } else if canToggleChain(trip) {
                Button {
                    Task { await toggleChained(trip) }
                } label: {
                    Label(
                        trip.chainedFromPrevious ? "Chained" : "Chain with previous",
                        systemImage: "link"
                    )
                    .font(.caption.weight(.medium))
                }
                .buttonStyle(.plain)
                .foregroundStyle(trip.chainedFromPrevious ? Color.accentColor : Color.secondary)
                .disabled(ignoringTripID == trip.id)
            }
            Spacer(minLength: 0)
            if !trip.excluded {
                Button("Ignore place") {
                    Task { await ignorePlace(trip) }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                .disabled(ignoringTripID == trip.id)
            }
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

    private func canToggleChain(_ trip: EvTripForecast) -> Bool {
        guard !trip.excluded, trip.skipReason == nil else { return false }
        return vehicleTrips.contains { other in
            other.id != trip.id
                && other.vehicleJobId == trip.vehicleJobId
                && other.date == trip.date
                && !other.excluded
                && other.skipReason == nil
                && other.startAt < trip.startAt
        }
    }

    private func toggleChained(_ trip: EvTripForecast) async {
        guard let api else { return }
        ignoringTripID = trip.id
        defer { ignoringTripID = nil }
        do {
            let result = try await api.setEvTripChained(
                siteID: siteID,
                tripID: trip.id,
                chained: !trip.chainedFromPrevious
            )
            trips = result.trips
            if let forecast = result.forecast { onForecastUpdated(forecast) }
            let reloadedStops = try await api.fetchEvTransientMapStops(siteID: siteID, date: nil)
            stops = reloadedStops.stops
        } catch {
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not update trip."
        }
    }

    private func toggleExcluded(_ trip: EvTripForecast) async {
        guard let api else { return }
        ignoringTripID = trip.id
        defer { ignoringTripID = nil }
        do {
            let result = try await api.setEvTripExcluded(siteID: siteID, tripID: trip.id, excluded: !trip.excluded)
            trips = result.trips
            if let forecast = result.forecast { onForecastUpdated(forecast) }
            let reloadedStops = try await api.fetchEvTransientMapStops(siteID: siteID, date: nil)
            stops = reloadedStops.stops
        } catch {
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not update trip."
        }
    }

    private func ignorePlace(_ trip: EvTripForecast) async {
        guard let api else { return }
        ignoringTripID = trip.id
        defer { ignoringTripID = nil }
        do {
            let result = try await api.ignoreEvTripLocation(siteID: siteID, tripID: trip.id, label: trip.displayTitle)
            trips = result.trips
            if let forecast = result.forecast { onForecastUpdated(forecast) }
            let reloadedStops = try await api.fetchEvTransientMapStops(siteID: siteID, date: nil)
            stops = reloadedStops.stops
        } catch {
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not ignore location."
        }
    }

    private func tripMetricsLine(_ trip: EvTripForecast) -> String {
        var parts = [shortDateLabel(trip.date)]
        if let miles = trip.distanceMiles {
            parts.append("\(miles.formatted(.number.precision(.fractionLength(0 ... 1)))) mi")
        }
        if let kwh = trip.estimatedWallKwh {
            parts.append("\(kwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh")
        }
        if trip.chainedFromPrevious { parts.append("Chained leg") }
        return parts.joined(separator: " · ")
    }

    private func shortDateLabel(_ isoDate: String) -> String {
        let parts = isoDate.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return isoDate }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let components = DateComponents(
            calendar: calendar, timeZone: .gmt,
            year: parts[0], month: parts[1], day: parts[2], hour: 12
        )
        guard let date = calendar.date(from: components) else { return isoDate }
        var style = Date.FormatStyle().weekday(.abbreviated).month(.abbreviated).day()
        style.timeZone = .gmt
        return style.format(date)
    }

    private func reasonLabel(_ reason: String) -> String {
        switch reason {
        case "ignored_location": "Ignored place"
        case "exceeds_max_miles": "Skipped (over round-trip cap)"
        case "untagged": "Skipped (tag required)"
        case "geocode_failed": "Location couldn't be matched"
        case "route_failed": "Route unavailable"
        default: reason
        }
    }
}
