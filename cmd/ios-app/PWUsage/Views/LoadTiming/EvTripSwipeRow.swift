import PWUsageCore
import SwiftUI

struct EvTripRowActionsModifier: ViewModifier {
    let trip: EvTripForecast
    let previousTripTitle: String?
    let onToggleExcluded: () -> Void
    let onToggleCombined: () -> Void
    let onIgnorePlace: () -> Void

    func body(content: Content) -> some View {
        content
            .swipeActions(edge: .trailing, allowsFullSwipe: true) { trailingActions }
            .swipeActions(edge: .leading, allowsFullSwipe: true) { leadingActions }
            .contextMenu { menuActions }
    }

    @ViewBuilder
    private var trailingActions: some View {
        Button(action: onToggleExcluded) {
            Label(trip.excluded ? "Include" : "Exclude", systemImage: trip.excluded ? "eye" : "eye.slash")
        }
        .tint(trip.excluded ? .green : .orange)
        if !trip.excluded {
            Button(role: .destructive, action: onIgnorePlace) {
                Label("Ignore", systemImage: "mappin.slash")
            }
        }
    }

    @ViewBuilder
    private var leadingActions: some View {
        if previousTripTitle != nil {
            Button(action: onToggleCombined) {
                Label(
                    trip.chainedFromPrevious ? "Separate" : "Combine",
                    systemImage: trip.chainedFromPrevious ? "arrow.triangle.branch" : "arrow.triangle.merge"
                )
            }
            .tint(trip.chainedFromPrevious ? .orange : .accentColor)
        }
    }

    @ViewBuilder
    private var menuActions: some View {
        if let previousTripTitle {
            Button(
                trip.chainedFromPrevious ? "Separate into own trip" : "Combine with \(previousTripTitle)",
                systemImage: trip.chainedFromPrevious ? "arrow.triangle.branch" : "arrow.triangle.merge",
                action: onToggleCombined
            )
        }
        Button(
            trip.excluded ? "Include trip" : "Exclude trip",
            systemImage: trip.excluded ? "eye" : "eye.slash",
            action: onToggleExcluded
        )
        if !trip.excluded {
            Button("Ignore place", systemImage: "mappin.slash", role: .destructive, action: onIgnorePlace)
        }
    }
}

struct EvTripRouteConnector: View {
    let isFirst: Bool
    let isLast: Bool

    var body: some View {
        VStack(spacing: 0) {
            Rectangle()
                .fill(isFirst ? Color.clear : Color.accentColor.opacity(0.4))
                .frame(width: 2, height: 10)
            Circle()
                .fill(Color.accentColor)
                .frame(width: 8, height: 8)
            Rectangle()
                .fill(isLast ? Color.clear : Color.accentColor.opacity(0.4))
                .frame(width: 2, height: 10)
        }
        .frame(width: 10)
    }
}

struct EvTripGroup: Identifiable {
    let trips: [EvTripForecast]
    var id: String { trips.first?.stableKey ?? "" }

    var totalsLabel: String {
        let miles = trips.compactMap(\.distanceMiles).reduce(0, +)
        let kwh = trips.compactMap(\.estimatedWallKwh).reduce(0, +)
        var parts: [String] = []
        if miles > 0 { parts.append("\(miles.formatted(.number.precision(.fractionLength(0 ... 1)))) mi") }
        if kwh > 0 { parts.append("\(kwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh") }
        return parts.joined(separator: " · ")
    }

    static func group(_ trips: [EvTripForecast]) -> [EvTripGroup] {
        var groups: [[EvTripForecast]] = []
        for trip in trips {
            if !trip.excluded,
               trip.chainedFromPrevious,
               let lastGroup = groups.last,
               let previous = lastGroup.last,
               !previous.excluded,
               previous.date == trip.date,
               previous.vehicleJobId == trip.vehicleJobId {
                groups[groups.count - 1].append(trip)
            } else {
                groups.append([trip])
            }
        }
        return groups.map(EvTripGroup.init)
    }
}

extension EvTripForecast {
    /// Stable identity across server re-syncs (where DB auto-increment `id` changes on `DELETE + INSERT`).
    var stableKey: String { "\(eventUidHash):\(vehicleJobId)" }

    func subtitle(isCombinedMember: Bool, locale: Locale = .current) -> String {
        let dateLabel = EvCalendarDateFormatting.coveredThrough(date, locale: locale) ?? date
        if excluded { return "\(dateLabel) · Excluded" }
        if let skipReason { return "\(dateLabel) · \(Self.reasonLabel(skipReason))" }
        var parts = isCombinedMember ? [] : [dateLabel]
        if let distanceMiles {
            parts.append("\(distanceMiles.formatted(.number.precision(.fractionLength(0 ... 1)))) mi")
        }
        if let estimatedWallKwh {
            parts.append("\(estimatedWallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh")
        }
        return parts.joined(separator: " · ")
    }

    private static func reasonLabel(_ reason: String) -> String {
        switch reason {
        case "ignored_location": "Ignored place"
        case "exceeds_max_miles": "Over round-trip cap"
        case "untagged": "Tag required"
        case "geocode_failed": "Location not matched"
        case "route_failed": "Route unavailable"
        default: reason
        }
    }

    func with(
        chainedFromPrevious: Bool? = nil,
        excluded: Bool? = nil,
        skipReason: String? = nil
    ) -> EvTripForecast {
        EvTripForecast(
            id: id,
            subscriptionId: subscriptionId,
            vehicleJobId: vehicleJobId,
            eventUidHash: eventUidHash,
            date: date,
            startAt: startAt,
            endAt: endAt,
            displayTitle: displayTitle,
            distanceMiles: distanceMiles,
            estimatedWallKwh: estimatedWallKwh,
            chainedFromPrevious: chainedFromPrevious ?? self.chainedFromPrevious,
            excluded: excluded ?? self.excluded,
            skipReason: skipReason ?? self.skipReason
        )
    }
}

enum EvCalendarDateFormatting {
    static func plugInHeadline(_ iso: String, timeZoneID: String, locale: Locale) -> String {
        guard let date = parseISO(iso) else { return "Plug in \(iso)" }
        let timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let timeStr = formattedTime(date, timeZone: timeZone, locale: locale)
        if cal.isDateInToday(date) { return "Plug in at \(timeStr)" }
        if cal.isDateInTomorrow(date) { return "Plug in tomorrow at \(timeStr)" }
        var dayStyle = Date.FormatStyle(locale: locale).weekday(.abbreviated)
        dayStyle.timeZone = timeZone
        return "Plug in \(dayStyle.format(date)) at \(timeStr)"
    }

    static func shortSessionTime(_ iso: String, timeZoneID: String, locale: Locale) -> String {
        guard let date = parseISO(iso) else { return iso }
        let timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        var style = Date.FormatStyle(locale: locale).weekday(.abbreviated).hour().minute()
        style.timeZone = timeZone
        return style.format(date)
    }

    static func coveredThrough(_ isoDate: String, locale: Locale) -> String? {
        let parts = isoDate.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let comps = DateComponents(
            calendar: calendar, timeZone: .gmt,
            year: parts[0], month: parts[1], day: parts[2], hour: 12
        )
        guard let date = calendar.date(from: comps) else { return nil }
        var style = Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day()
        style.timeZone = .gmt
        return style.format(date)
    }

    private static func parseISO(_ iso: String) -> Date? {
        let withFrac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let plain = Date.ISO8601FormatStyle(includingFractionalSeconds: false)
        return (try? withFrac.parse(iso)) ?? (try? plain.parse(iso))
    }

    private static func formattedTime(_ date: Date, timeZone: TimeZone, locale: Locale) -> String {
        var style = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)
        style.timeZone = timeZone
        return style.format(date)
    }
}
