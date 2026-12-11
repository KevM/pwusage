import SwiftUI

/// A car that has a calendar but no driving efficiency can't be planned from its trips, so the page falls
/// back to the on-device estimate and asks for the one thing that fixes it.
struct SmartShiftEfficiencyPrompt: View {
    static let text = "Set driving efficiency so Smart Shift can plan around your trips."
    static let buttonTitle = "Set Efficiency"

    let onOpenCarSettings: () -> Void

    var body: some View {
        LoadTimingCard {
            // The words sit beside the button only when they fit on a line with it; a longer sentence, at any
            // text size, puts the button under it instead of squeezing the words into a sliver.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    Text(Self.text).font(.subheadline).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    button
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text(Self.text).font(.subheadline).foregroundStyle(.secondary)
                    button
                }
            }
        }
    }

    private var button: some View {
        Button(Self.buttonTitle, action: onOpenCarSettings)
            .font(.subheadline.weight(.semibold))
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
    }
}

/// A car with no calendar is invited to link one, below its start times.
struct SmartShiftCalendarInvitation: View {
    static let title = "Plan around your calendar"
    static let text = "Link a calendar to schedule EV charging automatically."
    static let buttonTitle = "Set Up"

    let onOpenCalendarSettings: () -> Void

    var body: some View {
        LoadTimingCard {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    words
                    Spacer(minLength: 8)
                    button
                }
                VStack(alignment: .leading, spacing: 8) {
                    words
                    button
                }
            }
        }
    }

    private var words: some View {
        HStack(spacing: 12) {
            Image(systemName: "calendar.badge.plus").font(.title3).foregroundStyle(Color.emphasis)
            VStack(alignment: .leading, spacing: 2) {
                Text(Self.title).font(.subheadline.weight(.semibold))
                Text(Self.text).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var button: some View {
        Button(Self.buttonTitle, action: onOpenCalendarSettings)
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
    }
}

/// A car with a calendar whose page is the on-device estimate (no efficiency yet, or no rate plan) has no trips
/// list under its answer, so this keeps the way to the full list.
struct SmartShiftSeeAllTripsCard: View {
    let onSeeAll: () -> Void

    var body: some View {
        LoadTimingCard {
            Button(action: onSeeAll) {
                HStack(spacing: 8) {
                    Text(SmartShiftTripsCopy.seeAll(plannedCount: 0)).font(.subheadline)
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.emphasis)
        }
    }
}
