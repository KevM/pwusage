import PWUsageCore
import SwiftUI
#if canImport(UIKit)
    import UIKit
#endif

/// Horizontal swipe-action container for trip rows inside a `ScrollView`.
/// Leading swipe reveals Combine / Separate; trailing swipe reveals Exclude / Include and Ignore.
struct EvTripSwipeRow<Content: View>: View {
    let tripKey: String
    let isExcluded: Bool
    let isCombined: Bool
    let canCombine: Bool
    let previousTripTitle: String?
    @Binding var openTripKey: String?
    let onToggleExcluded: () -> Void
    let onToggleCombined: () -> Void
    let onIgnorePlace: () -> Void
    @ViewBuilder let content: () -> Content

    @State private var dragOffset: CGFloat = 0
    @State private var isDraggingHorizontally: Bool?

    private let leadingWidth: CGFloat = 92
    private var trailingWidth: CGFloat { isExcluded ? 86 : 164 }
    private let fullSwipeThreshold: CGFloat = 148

    private var restingOffset: CGFloat {
        guard openTripKey == tripKey else { return 0 }
        return dragOffset > 0 ? leadingWidth : (dragOffset < 0 ? -trailingWidth : 0)
    }

    var body: some View {
        ZStack {
            actionBackdrop
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .offset(x: dragOffset)
                .onTapGesture {
                    if dragOffset != 0 {
                        closeRow()
                    }
                }
                .gesture(swipeGesture)
        }
        .clipped()
        .contextMenu { contextMenuItems }
        .onChange(of: openTripKey) { _, newValue in
            if newValue != tripKey && dragOffset != 0 {
                withAnimation(.snappy(duration: 0.22)) { dragOffset = 0 }
            }
        }
    }

    private var actionBackdrop: some View {
        HStack(spacing: 0) {
            if canCombine && dragOffset > 0 {
                leadingActionButton
                    .frame(width: max(leadingWidth, dragOffset))
            }
            Spacer(minLength: 0)
            if dragOffset < 0 {
                trailingActionButtons
                    .frame(width: max(trailingWidth, -dragOffset))
            }
        }
    }

    private var leadingActionButton: some View {
        Button {
            triggerHaptic()
            closeRow()
            onToggleCombined()
        } label: {
            VStack(spacing: 3) {
                Image(systemName: isCombined ? "arrow.triangle.branch" : "arrow.triangle.merge")
                    .font(.subheadline.weight(.semibold))
                Text(isCombined ? "Separate" : "Combine")
                    .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(isCombined ? Color.orange : Color.accentColor)
        }
        .buttonStyle(.plain)
    }

    private var trailingActionButtons: some View {
        HStack(spacing: 0) {
            Button {
                triggerHaptic()
                closeRow()
                onToggleExcluded()
            } label: {
                VStack(spacing: 3) {
                    Image(systemName: isExcluded ? "eye" : "eye.slash")
                        .font(.subheadline.weight(.semibold))
                    Text(isExcluded ? "Include" : "Exclude")
                        .font(.caption2.weight(.semibold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(isExcluded ? Color.green : Color.orange)
            }
            .buttonStyle(.plain)

            if !isExcluded {
                Button {
                    triggerHaptic()
                    closeRow()
                    onIgnorePlace()
                } label: {
                    VStack(spacing: 3) {
                        Image(systemName: "mappin.slash")
                            .font(.subheadline.weight(.semibold))
                        Text("Ignore")
                            .font(.caption2.weight(.semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.red)
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder
    private var contextMenuItems: some View {
        if canCombine {
            if isCombined {
                Button("Separate into own trip", systemImage: "arrow.triangle.branch", action: onToggleCombined)
            } else {
                let label = previousTripTitle.map { "Combine with \($0)" } ?? "Combine with previous"
                Button(label, systemImage: "arrow.triangle.merge", action: onToggleCombined)
            }
        }
        Button(
            isExcluded ? "Include trip" : "Exclude trip",
            systemImage: isExcluded ? "eye" : "eye.slash",
            action: onToggleExcluded
        )
        if !isExcluded {
            Button("Ignore place", systemImage: "mappin.slash", role: .destructive, action: onIgnorePlace)
        }
    }

    private var swipeGesture: some Gesture {
        DragGesture(minimumDistance: 20, coordinateSpace: .local)
            .onChanged(handleDragChanged)
            .onEnded(handleDragEnded)
    }

    private func handleDragChanged(_ value: DragGesture.Value) {
        if isDraggingHorizontally == nil {
            let horizontal = abs(value.translation.width) > abs(value.translation.height) * 1.25
            isDraggingHorizontally = horizontal
            if horizontal, openTripKey != tripKey {
                openTripKey = tripKey
            }
        }
        guard isDraggingHorizontally == true else { return }
        let proposed = restingOffset + value.translation.width
        if proposed > 0 {
            dragOffset = canCombine ? min(proposed, fullSwipeThreshold + 24) : 0
        } else {
            dragOffset = max(proposed, -(trailingWidth + 60))
        }
    }

    private func handleDragEnded(_ value: DragGesture.Value) {
        defer { isDraggingHorizontally = nil }
        guard isDraggingHorizontally == true else { return }
        let proposed = restingOffset + value.translation.width
        if canCombine && proposed >= fullSwipeThreshold {
            triggerHaptic()
            closeRow()
            onToggleCombined()
        } else if proposed <= -fullSwipeThreshold {
            triggerHaptic()
            closeRow()
            onToggleExcluded()
        } else if canCombine && proposed > leadingWidth * 0.45 {
            openTripKey = tripKey
            withAnimation(.snappy(duration: 0.22)) { dragOffset = leadingWidth }
        } else if proposed < -trailingWidth * 0.35 {
            openTripKey = tripKey
            withAnimation(.snappy(duration: 0.22)) { dragOffset = -trailingWidth }
        } else {
            closeRow()
        }
    }

    private func closeRow() {
        if openTripKey == tripKey { openTripKey = nil }
        withAnimation(.snappy(duration: 0.22)) { dragOffset = 0 }
    }

    private func triggerHaptic() {
        #if canImport(UIKit)
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        #endif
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
