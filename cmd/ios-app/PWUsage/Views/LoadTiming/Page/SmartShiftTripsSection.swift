import PWUsageCore
import SwiftUI

/// The words on the trips rows, kept apart from the views so they can be tested.
enum SmartShiftTripsCopy {
    static func seeAll(plannedCount: Int) -> String {
        plannedCount > 1 ? "See all \(plannedCount) trips" : "See all trips"
    }

    /// One quiet line for trips the server skipped because it couldn't place them; nil when there are none.
    static func unlocated(count: Int) -> String? {
        switch count {
        case ..<1: nil
        case 1: "1 trip has no location we could find"
        default: "\(count) trips have no location we could find"
        }
    }
}

/// A car's next three trips, "See all", and a line about trips with no location. Excluded and skipped trips are
/// not in the three or the count. On its own it is a card; over the map it is a translucent panel.
struct SmartShiftTripsSection: View {
    enum Style { case card, overlay }

    let summary: EvTripSummary
    let timeZoneID: String
    var locale: Locale = .current
    /// The trip highlighted on the map, once there is one.
    var selectedKey: String?
    /// When set, rows are buttons that report the trip. Without it they are plain rows.
    var onSelect: ((EvSavedTrip) -> Void)?
    let onSeeAll: () -> Void
    var style: Style = .card

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        switch style {
        case .card:
            LoadTimingCard { rows }
        case .overlay:
            rows
                .padding(.horizontal, 16)
                .padding(.vertical, 4)
                .background(.thickMaterial)
        }
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(summary.next) { trip in
                row(trip)
                Divider()
            }
            if let line = SmartShiftTripsCopy.unlocated(count: summary.unlocatedCount) {
                link(line, systemImage: "mappin.slash", action: onSeeAll)
                    .foregroundStyle(.secondary)
                Divider()
            }
            link(SmartShiftTripsCopy.seeAll(plannedCount: summary.plannedCount), action: onSeeAll)
                .foregroundStyle(Color.emphasis)
        }
    }

    @ViewBuilder private func row(_ trip: EvSavedTrip) -> some View {
        let isSelected = trip.stableKey == selectedKey
        if let onSelect {
            Button { onSelect(trip) } label: { rowContent(trip, isSelected: isSelected) }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityHint("Shows this trip on the map")
        } else {
            rowContent(trip, isSelected: isSelected)
                .accessibilityElement(children: .combine)
        }
    }

    private func rowContent(_ trip: EvSavedTrip, isSelected: Bool) -> some View {
        // At accessibility sizes the time goes under the title; side by side the title would be a few letters wide.
        let stacked = dynamicTypeSize.isAccessibilitySize
        let arrangement = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        return arrangement {
            Text(trip.title).font(.subheadline).lineLimit(2)
            if !stacked { Spacer(minLength: 8) }
            Text(EvCalendarDateFormatting.shortSessionTime(trip.startAt, timeZoneID: timeZoneID, locale: locale))
                .font(.subheadline)
                .foregroundStyle(Color.secondary)
        }
        .fontWeight(isSelected ? .bold : .regular)
        .foregroundStyle(isSelected ? Color.emphasis : .primary)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func link(_ title: String, systemImage: String? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let systemImage { Image(systemName: systemImage) }
                Text(title).font(.subheadline)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
