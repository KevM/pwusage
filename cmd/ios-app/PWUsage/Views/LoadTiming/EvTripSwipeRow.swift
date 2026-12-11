import PWUsageCore
import SwiftUI

/// What a person can do to a trip. Shown the same three ways: swipes, the long-press menu and the visible
/// actions button, so no action rests on a swipe alone.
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
            .contextMenu { items }
    }

    private var items: some View {
        EvTripActionItems(
            trip: trip, previousTripTitle: previousTripTitle, onToggleExcluded: onToggleExcluded,
            onToggleCombined: onToggleCombined, onIgnorePlace: onIgnorePlace)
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
}

/// The buttons for one trip, with words.
struct EvTripActionItems: View {
    let trip: EvTripForecast
    let previousTripTitle: String?
    let onToggleExcluded: () -> Void
    let onToggleCombined: () -> Void
    let onIgnorePlace: () -> Void

    var body: some View {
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

/// A button with the trip's actions in a menu, at least 44 pt, for the person who doesn't swipe.
struct EvTripActionMenu: View {
    let trip: EvTripForecast
    let previousTripTitle: String?
    let onToggleExcluded: () -> Void
    let onToggleCombined: () -> Void
    let onIgnorePlace: () -> Void

    var body: some View {
        Menu {
            EvTripActionItems(
                trip: trip, previousTripTitle: previousTripTitle, onToggleExcluded: onToggleExcluded,
                onToggleCombined: onToggleCombined, onIgnorePlace: onIgnorePlace)
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.title3)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Actions for \(trip.displayTitle)")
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
    /// The line under a trip's title: its start, then why it isn't in the plan, or how far and how much.
    func detail(timeZoneID: String, locale: Locale = .current) -> String {
        var parts: [String] = []
        if let start = EvCalendarDateFormatting.parseISO(startAt) {
            var style = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)
            style.timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
            parts.append(style.format(start))
        }
        if excluded {
            parts.append("Excluded")
        } else if let skipReason {
            parts.append(Self.reasonLabel(skipReason))
        } else {
            let number = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(0 ... 1)).locale(locale)
            if let distanceMiles { parts.append("\(distanceMiles.formatted(number)) mi") }
            if let estimatedWallKwh { parts.append("\(estimatedWallKwh.formatted(number)) kWh") }
        }
        return parts.joined(separator: " · ")
    }

    static func reasonLabel(_ reason: String) -> String {
        switch reason {
        case "ignored_location": "Ignored place"
        case "exceeds_max_miles", "over_driving_limit": "Over round-trip cap"
        case "location_not_found": "Location not found"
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
    /// How a start reads in a sentence, judged in the site's time zone: "at 7:00 PM", "tomorrow at 7:00 PM",
    /// "Wed at 7:00 PM". A start 7 or more days away adds the date ("Wed, Dec 23 at 7:00 PM"), since a bare
    /// weekday would mean the wrong Wednesday. A start already past says so ("earlier today at 1:00 AM",
    /// "yesterday at 7:00 PM"), so it is never mistaken for one still to come.
    struct StartPhrase: Equatable {
        /// After "Plug in ": "at 7:00 PM", "tomorrow at 7:00 PM", "Wed at 7:00 PM".
        let headline: String
        /// Mid-sentence, lower case: "today at 7:00 PM", "tomorrow at 7:00 PM", "Wed at 7:00 PM".
        let inline: String
        /// A short line on its own, with no "at" so it fits a menu: "Today 7:00 PM", "Tomorrow 7:00 PM",
        /// "Wed 7:00 PM".
        let menu: String
    }

    static func startPhrase(_ iso: String, timeZoneID: String, now: Date, locale: Locale) -> StartPhrase {
        guard let date = parseISO(iso) else { return StartPhrase(headline: iso, inline: iso, menu: iso) }
        let timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let time = formattedTime(date, timeZone: timeZone, locale: locale)
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: now), to: cal.startOfDay(for: date)).day ?? 0
        func dated(_ style: Date.FormatStyle) -> String {
            var style = style
            style.timeZone = timeZone
            return style.format(date)
        }
        if date < now {
            switch days {
            case 0:
                return StartPhrase(headline: "earlier today at \(time)", inline: "earlier today at \(time)",
                                   menu: "Earlier today \(time)")
            case -1:
                return StartPhrase(headline: "yesterday at \(time)", inline: "yesterday at \(time)",
                                   menu: "Yesterday \(time)")
            default:
                let day = dated(Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day())
                return StartPhrase(headline: "\(day) at \(time)", inline: "\(day) at \(time)", menu: "\(day) \(time)")
            }
        }
        switch days {
        case 0:
            return StartPhrase(headline: "at \(time)", inline: "today at \(time)", menu: "Today \(time)")
        case 1:
            return StartPhrase(headline: "tomorrow at \(time)", inline: "tomorrow at \(time)",
                               menu: "Tomorrow \(time)")
        default:
            let day = days >= 7
                ? dated(Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day())
                : dated(Date.FormatStyle(locale: locale).weekday(.abbreviated))
            return StartPhrase(headline: "\(day) at \(time)", inline: "\(day) at \(time)", menu: "\(day) \(time)")
        }
    }

    /// `start <= now < end`; false when either time doesn't parse.
    static func isWithin(start: String, end: String, now: Date) -> Bool {
        guard let start = parseISO(start), let end = parseISO(end) else { return false }
        return start <= now && now < end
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

    static func parseISO(_ iso: String) -> Date? {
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
